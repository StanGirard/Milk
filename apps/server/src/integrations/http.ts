import { ApiPathSchema, ApiQuerySchema, type ApiCall, type HttpIntegration } from "../../../../packages/core/src/index.js";
import { readResponse } from "./response.js";
import { endpoint, openClient } from "../connections/network.js";
import { problem, ServiceError } from "../services/common.js";

type Operation = HttpIntegration["actions"][number];
export type ExternalApi = (
  definition: HttpIntegration, action: Operation, key: string, input: ApiCall["input"],
) => Promise<unknown>;

export function validateInput(action: Operation, input: ApiCall["input"]) {
  if (action.dynamic) {
    if (!ApiPathSchema.safeParse(input.path).success ||
        (input.query !== undefined && !ApiQuerySchema.safeParse(input.query).success) ||
        (input.body !== undefined && (!input.body || Array.isArray(input.body) || typeof input.body !== "object")) ||
        Object.keys(input).some(k => k !== "path" && k !== "query" && !(k === "body" && action.method === "POST"))) {
      problem(400, "API_INPUT");
    }
    return;
  }
  for (const [field, value] of Object.entries(input)) {
    if (!action.fields.includes(field) ||
        (action.method === "GET" && !["string", "boolean", "number"].includes(typeof value))) {
      problem(400, "API_INPUT");
    }
  }
}

// A fixed HTTPS origin and credential header come only from the saved
// connection. No URL, headers, cookies or redirects are taken from the app.
export function externalApi(connect = openClient): ExternalApi {
  return async (definition, action, key, input) => {
    validateInput(action, input);
    const target = endpoint(definition.origin);
    const { auth } = definition;
    const payload = (action.dynamic ? input.body ?? {} : input) as ApiCall["input"];
    const route = action.dynamic ? String(input.path) : action.path;
    // Existing HTTP actions pointing at a Streamable HTTP MCP endpoint
    // must negotiate both response types on the first attempt. Never replay
    // a POST on failure or change the request body/credential binding.
    const mcp = action.method === "POST" && /\/mcp\/?$/.test(route) &&
      payload.jsonrpc === "2.0" && payload.method === "tools/call" &&
      (typeof payload.id === "string" || typeof payload.id === "number");
    const stream = definition.accept === "json-sse" || mcp;
    const headers: Record<string, string> = { accept: stream ? "application/json, text/event-stream" : "application/json",
      "user-agent": "Milk/1.0" };
    if (auth === "bearer" || auth === "token") headers.authorization = (auth === "bearer" ? "Bearer " : "Token ") + key;
    else headers[auth] = key;
    const query = new URLSearchParams();
    const params = action.dynamic ? input.query ?? {} : action.method === "GET" ? input : {};
    for (const [name, value] of Object.entries(params)) query.set(name, String(value));
    if (action.method === "POST") headers["content-type"] = "application/json";
    const path = route + (query.size ? "?" + query : "");
    if (path.length > 4096) problem(400, "API_INPUT");
    const client = connect(target);
    try {
      const result = await client.request({
        path, method: action.method, headers, signal: AbortSignal.timeout(9000),
        ...(action.method === "POST" && { body: JSON.stringify(payload) }),
      });
      const { statusCode, body } = result;
      try {
        if (statusCode === 401 || statusCode === 403) problem(403, "API_ACCESS");
        if (statusCode === 429) problem(429, "API_RATE_LIMIT");
        if ([400, 404, 405, 406, 415, 422].includes(statusCode)) problem(400, "API_HTTP_" + statusCode);
        if (statusCode < 200 || statusCode >= 300) problem(502, "API_UPSTREAM");
        if (statusCode === 204) return null;
        const mime = result.headers["content-type"];
        if (typeof mime !== "string") problem(502, "API_FORMAT");
        return await readResponse(body, mime.split(";", 1)[0].trim().toLowerCase(), stream, payload);
      } finally {
        if (!body.readableEnded) body.on("error", () => {}).destroy();
      }
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      problem(502, "API_UPSTREAM");
    } finally {
      await client.destroy();
    }
  };
}
