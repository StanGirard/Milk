import { z } from "zod";
import { createHash } from "node:crypto";
import { kit } from "../../../../packages/kit/src/catalog.js";

// Revision 2026-07-28 carries its version on every request. Earlier clients
// open with initialize. Milk keeps no session in either case.
const modern = "2026-07-28";
const legacy = ["2025-11-25", "2025-06-18"];
const prefix = "io.modelcontextprotocol/";
const serverInfo = { name: "milk", title: "Milk", version: "1.10.0" };

// Immutable files from this release only. URI lookup never touches the host filesystem.
const files = kit.skills.map(({ frontmatter, text }) => {
  const uri = "skill://milk/" + frontmatter.name + "/SKILL.md";
  const size = Buffer.byteLength(text);
  const digest = "sha256:" + createHash("sha256").update(text).digest("hex");
  const mimeType = "text/markdown";
  return { entry: { uri, frontmatter, resources: [{ uri, digest, size }] },
    resource: { uri, mimeType, size, ...frontmatter }, content: { uri, mimeType, text } };
});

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
    const name = headerText(header("Mcp-Name"));
    if (header("Mcp-Method") !== method || (method === "tools/call" && name !== params.name) ||
        (method === "resources/read" && name !== params.uri)) {
      return failure(400, request, -32020, "Mcp-Method or Mcp-Name header does not match the request");
    }
  }

  function result(value: object, cached = false): Reply {
    return { status: 200, body: { jsonrpc: "2.0", id: request, result: stateless ? {
      resultType: "complete", ...value, ...(cached && { ttlMs: 300_000, cacheScope: "private" }),
      _meta: { [prefix + "serverInfo"]: serverInfo },
    } : value } };
  }

  const capabilities = { tools: {}, resources: {}, extensions: { [prefix + "skills"]: {} } };
  if (method === "resources/list" || method === "skills/list" || method === "resources/templates/list") {
    if (params.cursor !== undefined) return failure(200, request, -32602, "Unknown cursor");
    if (method === "resources/list") return result({ resources: files.map(f => f.resource) }, true);
    if (method === "skills/list") return result({ skills: files.map(f => f.entry) }, true);
    return result({ resourceTemplates: [] }, true);
  }
  if (method === "resources/read" || method === "skills/get") {
    const file = files.find(item => item.entry.uri === params.uri);
    if (!file) return failure(200, request, -32602, "Unknown resource URI");
    return result(method === "skills/get" ? { skill: file.entry } : { contents: [file.content] }, true);
  }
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
