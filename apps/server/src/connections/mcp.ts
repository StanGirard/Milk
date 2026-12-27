import { setImmediate } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { Client, Dispatcher } from "undici";
import { z } from "zod";
import { toolName, type ConnectionCall } from "../../../../packages/core/src/index.js";
import { jsonObject, jsonValue } from "../../../../packages/core/src/records.js";
import { candidate, checkPayload, compiles, supportsCrispy, validator, type ApprovedTool } from "./contracts.js";
import { fail } from "./errors.js";
import { endpoint } from "./network.js";

const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const page = z.object({
  tools: z.array(z.unknown()).max(256),
  nextCursor: z.string().min(1).max(2048).optional(),
});
const result = z.object({
  isError: z.boolean().optional(),
  structuredContent: jsonObject.optional(),
  content: z.array(z.unknown()).optional(),
});

function terminal(data: string, id: number) {
  const message = JSON.parse(data);
  if (message?.jsonrpc !== "2.0") fail("INVALID_RESPONSE");
  // The provider's own requests and notifications may precede the reply.
  if (typeof message.method === "string") return;
  if (message.id !== id || "error" in message || message.result == null) fail("INVALID_RESPONSE");
  return message.result as unknown;
}

async function read(body: Dispatcher.ResponseData["body"], sse: boolean, id: number) {
  const decoder = new TextDecoder("utf8", { fatal: true });
  let buffer = "";
  let size = 0;
  const data: string[] = [];
  for await (const chunk of body) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) fail("INVALID_RESPONSE");
    const text = decoder.decode(chunk, { stream: true });
    buffer += text;
    if (!sse || !text.includes("\n")) continue;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      if (!line && data.length) {
        const event = data.join("\n");
        data.length = 0;
        if (!event) continue;
        const value = terminal(event, id);
        if (value !== undefined) return value;
      }
    }
  }
  if (!sse) return terminal(buffer + decoder.decode(), id) ?? fail("INVALID_RESPONSE");
  fail("INVALID_RESPONSE");
}

export type OpenClient = (url: URL) => Client;

// One fresh, origin-scoped session per discovery or call. Client.request
// sends one request to its own origin and never follows redirects.
export async function mcp(
  open: OpenClient, url: string, token?: string,
  action?: { call: ConnectionCall; approved: ApprovedTool; builtin: boolean; recheck: () => Promise<void> },
) {
  const target = endpoint(url);
  const client = open(target);
  const signal = AbortSignal.timeout(15000);
  let session: string | undefined;
  let version: string | undefined;
  let sequence = 0;
  const context = () => ({
    ...(token && { authorization: "Bearer " + token }),
    ...(session && { "mcp-session-id": session }),
    ...(version && { "mcp-protocol-version": version }),
  });

  async function send(method: string, params?: object, notify = false) {
    const id = notify ? undefined : ++sequence;
    const response = await client.request({
      method: "POST", path: target.pathname, signal,
      headers: {
        accept: "application/json, text/event-stream", "content-type": "application/json", ...context(),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    const { headers, statusCode, body } = response;
    try {
      if (statusCode === 401 || statusCode === 403) fail("DISCONNECTED");
      if (notify && (statusCode === 202 || statusCode === 204)) return;
      if (statusCode !== 200 || id === undefined) fail("UNAVAILABLE");
      if (method === "initialize") {
        session = z.string().regex(/^[!-~]{1,1024}$/).optional().parse(headers["mcp-session-id"]);
      }
      const mime = String(headers["content-type"]).split(";")[0].trim().toLowerCase();
      if (mime !== "application/json" && mime !== "text/event-stream") fail("INVALID_RESPONSE");
      return await read(body, mime === "text/event-stream", id);
    } finally {
      // Aborting a still-open SSE response emits a local stream error.
      if (!body.readableEnded) body.on("error", () => {}).destroy();
    }
  }

  // Stateful providers keep a session until told that it is over. The caller
  // does not wait for that.
  async function close() {
    try {
      if (session) await (await client.request({
        method: "DELETE", path: target.pathname, headers: context(), signal: AbortSignal.timeout(3000),
      })).body.dump();
    } catch { /* The provider expires the session on its own. */ }
    await client.destroy();
  }

  try {
    const init = await send("initialize", {
      protocolVersion: versions[0], capabilities: {}, clientInfo: { name: "Milk", version: "1" },
    });
    version = z.object({ protocolVersion: z.enum(versions) }).parse(init).protocolVersion;
    await send("notifications/initialized", undefined, true);

    const tools: ApprovedTool[] = [];
    let metadataBytes = 0;
    const names = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const listed = page.parse(await send("tools/list", cursor ? { cursor } : {}));
      for (const raw of listed.tools) {
        const { name } = z.object({ name: toolName }).parse(raw);
        if (names.has(name) || names.size >= 256) fail("INVALID_RESPONSE");
        names.add(name);
        if (action && name !== action.call.tool) continue;
        const tool = candidate(raw, token);
        if (!tool) continue;
        // Compiling is slow and synchronous: count it before, yield after.
        metadataBytes += Buffer.byteLength(JSON.stringify(tool));
        if (metadataBytes > 256 * 1024) fail("INVALID_RESPONSE");
        if (compiles(tool)) tools.push(tool);
        await setImmediate();
      }
      cursor = listed.nextCursor;
      if (cursor) {
        if (cursors.has(cursor) || cursors.size >= 15) fail("INVALID_RESPONSE");
        cursors.add(cursor);
      }
    } while (cursor);
    if (!action) return { tools };

    const { call, approved, builtin } = action;
    const current = tools[0];
    if (!current || (builtin ? !supportsCrispy(current.inputSchema) : !isDeepStrictEqual(approved, current)) ||
        !validator(current.inputSchema)(call.input)) fail("TOOL_CHANGED");
    await action.recheck();
    const reply = result.parse(await send("tools/call", { name: call.tool, arguments: call.input }));
    if (reply.isError) fail("INVALID_RESPONSE");
    let output: z.infer<typeof jsonValue> | undefined = reply.structuredContent;
    if (output === undefined) {
      const [part] = z.tuple([z.object({ type: z.literal("text"), text: z.string() })]).parse(reply.content);
      output = jsonValue.parse(JSON.parse(part.text));
    }
    checkPayload(output, token);
    if (current.outputSchema && !validator(current.outputSchema)(output)) fail("INVALID_RESPONSE");
    return { output };
  } finally {
    void close();
  }
}
