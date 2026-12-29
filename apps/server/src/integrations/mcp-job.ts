import { z } from "zod";
import type { ApiCall } from "../../../../packages/core/src/index.js";
import { checkPayload } from "../connections/contracts.js";
import { problem } from "../services/common.js";

type Json = ApiCall["input"][string];
type Send = (request: ApiCall["input"], phase: "initialize" | "ready" | "tool") =>
  Promise<{ value: Json; id?: string | string[] }>;

const versions = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const initialized = z.object({
  result: z.object({ protocolVersion: z.enum(versions), capabilities: z.object({ tools: z.object({}) }) }),
  error: z.never().optional(),
});
const sessionId = z.string().regex(/^[!-~]{1,1024}$/).optional();
const reply = z.union([
  z.object({ result: z.object({ isError: z.boolean().optional() }), error: z.never().optional() }),
  z.object({ error: z.object({ code: z.int(), message: z.string() }), result: z.never().optional() }),
]);

// The HTTP job consumes the original JSON-RPC envelope, unlike a registered
// connector that discovers tools and projects a schema-checked result.
export async function mcpJob(send: Send, headers: Record<string, string>, request: ApiCall["input"],
  key: string, beforeTool?: () => Promise<void>) {
  const init = await send({
    jsonrpc: "2.0", id: request.id === 1 ? 2 : 1, method: "initialize",
    params: { protocolVersion: versions[0], capabilities: {}, clientInfo: { name: "Milk", version: "1" } },
  }, "initialize");
  const hello = initialized.safeParse(init.value);
  const session = sessionId.safeParse(init.id);
  if (!hello.success || !session.success) problem(502, "API_FORMAT");
  // These headers belong exclusively to this invocation's client. No
  // cookies, cross-call reuse, app-provided headers or session resumption.
  headers["mcp-protocol-version"] = hello.data.result.protocolVersion;
  if (session.data) headers["mcp-session-id"] = session.data;
  await send({ jsonrpc: "2.0", method: "notifications/initialized" }, "ready");
  await beforeTool?.();
  const { value } = await send(request, "tool");
  if (!reply.safeParse(value).success) problem(502, "API_FORMAT");
  try {
    checkPayload(value, key);
    if (session.data) checkPayload(value, session.data);
  } catch { problem(502, "API_FORMAT"); }
  return value;
}
