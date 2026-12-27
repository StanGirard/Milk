import { z } from "zod";

// Revision 2026-07-28 carries its version on every request. Earlier clients
// open with initialize. Milk keeps no session in either case.
const modern = "2026-07-28";
const legacy = ["2025-11-25", "2025-06-18"];
const prefix = "io.modelcontextprotocol/";
const serverInfo = { name: "milk", title: "Milk", version: "1.0.0" };

const id = z.union([z.string(), z.number()]);
const message = z.looseObject({
  jsonrpc: z.literal("2.0"), id: id.optional(), method: z.string(),
  params: z.looseObject({ _meta: z.looseObject({}).optional() }).optional(),
});
const invocation = z.looseObject({
  name: z.string(), arguments: z.record(z.string(), z.unknown()).optional(),
});

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: true };
export type Server = {
  instructions: string;
  tools: object[];
  // Undefined means that no tool has this name.
  call(name: string, input: unknown): Promise<ToolResult | undefined>;
};
export type Reply = { status: 200 | 202 | 400 | 404; body?: object };

function failure(status: Reply["status"], id: string | number | undefined, code: number, text: string, data?: object): Reply {
  return { status, body: { jsonrpc: "2.0", id, error: { code, message: text, data } } };
}

function headerText(value: string | undefined) {
  const encoded = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(value ?? "")?.[1];
  return encoded === undefined ? value : Buffer.from(encoded, "base64").toString();
}

export async function respond(value: unknown, header: (name: string) => string | undefined, server: Server): Promise<Reply> {
  const parsed = message.safeParse(value);
  if (!parsed.success) {
    const known = id.safeParse(value && typeof value === "object" && "id" in value ? value.id : undefined);
    return failure(400, known.data, -32600, "Expected a single JSON-RPC 2.0 request");
  }
  const { id: request, method, params = {} } = parsed.data;
  if (request === undefined) return { status: 202 };
  const { _meta: meta } = params;
  const sent = header("MCP-Protocol-Version");
  const version = meta?.[prefix + "protocolVersion"];
  const stateless = version !== undefined || (method !== "initialize" && sent !== undefined && !legacy.includes(sent));

  if (stateless) {
    if (typeof version !== "string") return failure(400, request, -32602, "Missing protocol version in _meta");
    if (sent !== version) return failure(400, request, -32020, "MCP-Protocol-Version header does not match the request");
    if (version !== modern) {
      return failure(400, request, -32022, "Unsupported protocol version", { supported: [modern, ...legacy], requested: version });
    }
    if (!z.looseObject({}).safeParse(meta?.[prefix + "clientCapabilities"]).success) {
      return failure(400, request, -32602, "Missing client capabilities in _meta");
    }
    if (header("Mcp-Method") !== method || (method === "tools/call" && headerText(header("Mcp-Name")) !== params.name)) {
      return failure(400, request, -32020, "Mcp-Method or Mcp-Name header does not match the request");
    }
  }

  function result(value: object, cached = false): Reply {
    return { status: 200, body: { jsonrpc: "2.0", id: request, result: stateless ? {
      resultType: "complete", ...value, ...(cached && { ttlMs: 300_000, cacheScope: "private" }),
      _meta: { [prefix + "serverInfo"]: serverInfo },
    } : value } };
  }

  const capabilities = { tools: {} };
  if (method === "tools/list") return result({ tools: server.tools }, true);
  if (method === "tools/call") {
    const call = invocation.safeParse(params);
    const output = call.success && await server.call(call.data.name, call.data.arguments ?? {});
    return output ? result(output) : failure(200, request, -32602, "Unknown tool or invalid arguments");
  }
  if (stateless && method === "server/discover") {
    return result({ supportedVersions: [modern, ...legacy], capabilities, instructions: server.instructions }, true);
  }
  if (!stateless && method === "initialize") {
    const requested = legacy.find(item => item === params.protocolVersion) ?? legacy[0];
    return result({ protocolVersion: requested, capabilities, serverInfo, instructions: server.instructions });
  }
  if (!stateless && method === "ping") return result({});
  return failure(stateless ? 404 : 200, request, -32601, "Method not found");
}
