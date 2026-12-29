import { ApiPathSchema, ApiQuerySchema, type ApiCall, type HttpIntegration } from "../../../../packages/core/src/index.js";
import { jsonValue } from "../../../../packages/core/src/records.js";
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
    const headers: Record<string, string> = { accept: "application/json", "user-agent": "Milk/1.0" };
    if (auth === "bearer" || auth === "token") headers.authorization = (auth === "bearer" ? "Bearer " : "Token ") + key;
    else headers[auth] = key;
    const query = new URLSearchParams();
    const params = action.dynamic ? input.query ?? {} : action.method === "GET" ? input : {};
    for (const [name, value] of Object.entries(params)) query.set(name, String(value));
    if (action.method === "POST") headers["content-type"] = "application/json";
    const path = (action.dynamic ? String(input.path) : action.path) + (query.size ? "?" + query : "");
    if (path.length > 4096) problem(400, "API_INPUT");
    const client = connect(target);
    try {
      const result = await client.request({
        path, method: action.method, headers, signal: AbortSignal.timeout(9000),
        ...(action.method === "POST" && { body: JSON.stringify(action.dynamic ? input.body ?? {} : input) }),
      });
      const { statusCode, body } = result;
      if (statusCode === 401 || statusCode === 403) problem(403, "API_ACCESS");
      if (statusCode === 429) problem(429, "API_RATE_LIMIT");
      if (statusCode < 200 || statusCode >= 300) problem(502, "API_UPSTREAM");
      if (statusCode === 204) return null;
      const mime = result.headers["content-type"];
      if (typeof mime !== "string" || !/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(mime)) problem(502, "API_FORMAT");
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of body) {
        size += chunk.length;
        if (size > 1024 * 1024) problem(413, "API_TOO_LARGE");
        chunks.push(chunk);
      }
      try {
        return jsonValue.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks))));
      } catch {
        problem(502, "API_FORMAT");
      }
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      problem(502, "API_UPSTREAM");
    } finally {
      await client.destroy();
    }
  };
}
