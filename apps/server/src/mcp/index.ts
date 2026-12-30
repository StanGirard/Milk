import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import type { Pool } from "pg";
import { ApiErrorSchema, routes, type Actor, type Operation, type Output, type SchedulePolicy } from "../../../../packages/core/src/index.js";
import { BlockError } from "../../../../packages/kit/src/catalog.js";
import { MetadataStore } from "../base/index.js";
import { instructions } from "./guide.js";
import { ToolError } from "./project.js";
import { respond, type ToolResult } from "./protocol.js";
import { find, listing, type Api } from "./tools.js";

export type McpOptions = { pool: Pool; publicOrigin: string; requireActor(c: Context): Promise<Actor> };

// What an agent can do next about an API refusal.
const hints: Record<string, string> = {
  SLUG_TAKEN: "Choose another slug.",
  VERSION_CONFLICT: "The live version changed. Call get_app and start again from the live version.",
  INCOMPATIBLE_SCHEMA: "Keep every existing table, column, type and visibility. You can only add tables and columns.",
  INVALID_ARCHIVE: "Check file names (no hidden, credential or archive files) and send text as UTF-8.",
  APP_NOT_CONNECTED: "Use list_exchanges and ask the source owner for access in Studio → Échanges.",
  APP_CONTRACT_CHANGED: "Refresh the definition with list_exchanges and prepare a new draft.",
  INVALID_DATA: "Check that the seed only uses declared tables and columns with matching types.",
  TOO_MANY_ROWS: "The table has more than 1,000 rows. Read it from the app with a filter.",
  NOT_FOUND: "It does not exist or this person has no access. See list_apps.",
  not_found: "It does not exist or this person has no access. See list_apps.",
};

function rpcError(c: Context, status: 400 | 401 | 403 | 405 | 413, message: string) {
  return c.json({ jsonrpc: "2.0", error: { code: -32600, message } }, status);
}

export function registerMcp(app: Hono, { pool, publicOrigin, requireActor }: McpOptions) {
  const store = new MetadataStore(pool);

  function client(authorization: string): Api {
    return async <K extends Operation>(operation: K, input: object, params: Record<string, string> = {}, policy?: SchedulePolicy) => {
      const { method, path } = routes[operation];
      const target = path.replace(/:(\w+)/g, (_, key: string) => encodeURIComponent(params[key]));
      const search = operation === "data"
        ? new URLSearchParams(Object.entries(input).map(([k, v]) => [k, String(v)])).toString() : "";
      const response = await app.request(publicOrigin + target + (search ? "?" + search : ""), {
        method,
        headers: { Host: new URL(publicOrigin).host, Authorization: authorization, "Content-Type": "application/json", "X-Milk-Drafts": "1",
          "X-Milk-Visibility": "2", ...(policy && { "X-Milk-Schedules": policy }),
          ...((operation === "integrations" || operation === "appConfig") && { "X-Milk-Mcp-Tools": "1" }),
          ...(operation === "jobs" && { "X-Milk-Job-Health": "1" }),
          ...((operation === "jobs" || operation === "jobTests") && { "X-Milk-Job-Diagnostics": "1" }) },
        ...(method !== "GET" && { body: JSON.stringify(input) }),
      });
      const value: unknown = await response.json();
      if (response.ok) return value as Output<K>;
      const { code, message } = ApiErrorSchema.parse(value).error;
      throw new ToolError(code, [message.replace(/\.$/, ""), hints[code]].filter(Boolean).join(". "));
    };
  }

  async function call(authorization: string, name: string, input: unknown): Promise<ToolResult | undefined> {
    const tool = find(name);
    if (!tool) return;
    try {
      const token = authorization.replace(/^Bearer\s+/i, "");
      const value = await tool.invoke({ api: client(authorization), store, origin: publicOrigin, token }, input);
      return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] };
    } catch (error) {
      // Unexpected failures keep their details on the server.
      const text = error instanceof ToolError || error instanceof BlockError ? error.code + ": " + error.message
        : "UNAVAILABLE: Milk could not complete this. Check the current state with get_app before retrying.";
      return { content: [{ type: "text", text }], isError: true };
    }
  }

  // A page opened in a browser has cookies but no token. Only accept tokens.
  app.on(["GET", "DELETE"], "/mcp", c => {
    c.header("Allow", "POST");
    return rpcError(c, 405, `Connect an MCP client with a token from ${publicOrigin}/tokens`);
  });
  app.post("/mcp", async (c, next) => {
    c.header("Cache-Control", "no-store");
    try {
      if (c.req.header("Authorization") === undefined) throw new HTTPException(401);
      await requireActor(c);
    } catch (error) {
      if (!(error instanceof HTTPException) || (error.status !== 401 && error.status !== 403)) throw error;
      if (error.status === 403) return rpcError(c, 403, "Access denied");
      c.header("WWW-Authenticate", 'Bearer realm="Milk"');
      return rpcError(c, 401, `Use an active token from ${publicOrigin}/tokens as a bearer token`);
    }
    await next();
  }, bodyLimit({ maxSize: 12 * 1024 * 1024, onError: c => rpcError(c, 413, "Request exceeds 12 MiB. Use the Milk CLI") }), async c => {
    let message: unknown;
    try {
      message = await c.req.json();
    } catch {
      return c.json({ jsonrpc: "2.0", error: { code: -32700, message: "Expected JSON" } }, 400);
    }
    const authorization = c.req.header("Authorization")!;
    const reply = await respond(message, name => c.req.header(name), {
      instructions, tools: listing, call: (name, input) => call(authorization, name, input),
    });
    return reply.body ? c.json(reply.body, reply.status) : c.body(null, reply.status);
  });
}
