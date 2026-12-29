import type { Dispatcher } from "undici";
import type { ApiCall } from "../../../../packages/core/src/index.js";
import { jsonValue } from "../../../../packages/core/src/records.js";
import { problem, ServiceError } from "../services/common.js";

type Json = ApiCall["input"][string];
type Body = Dispatcher.ResponseData["body"];

function matches(value: Json, requestId: string | number | undefined) {
  if (value && typeof value === "object" && !Array.isArray(value) && value.jsonrpc === "2.0") {
    if (typeof value.method === "string") return false;
    return (requestId === undefined || value.id === requestId) && ("result" in value || "error" in value);
  }
  return requestId === undefined;
}

// A snapshot consumes a single JSON response, never a long-lived subscription.
// When sending JSON-RPC, ignore progress notifications and unrelated events.
export async function readResponse(body: Body, mime: string, stream: boolean, request: ApiCall["input"]) {
  const events = stream && mime === "text/event-stream";
  if (!events && !/^application\/(?:[\w.-]+\+)?json$/.test(mime)) problem(502, "API_FORMAT");
  const id = stream && request.jsonrpc === "2.0" && (typeof request.id === "number" || typeof request.id === "string")
    ? request.id : undefined;
  const decoder = new TextDecoder("utf8", { fatal: true });
  let size = 0;
  let buffer = "";
  let cr = false;
  const data: string[] = [];
  try {
    for await (const chunk of body) {
      size += chunk.length;
      if (size > 1024 * 1024) problem(413, "API_TOO_LARGE");
      let text = decoder.decode(chunk, { stream: true });
      if (!text) continue;
      if (!events) {
        buffer += text;
        continue;
      }
      // A CRLF pair may cross the boundary between two network chunks.
      if (cr && text.startsWith("\n")) text = text.slice(1);
      cr = text.endsWith("\r");
      const lines = text.split(/\r\n|[\r\n]/);
      lines[0] = buffer + lines[0];
      buffer = lines.pop()!;
      for (const line of lines) {
        if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        else if (line === "data") data.push("");
        else if (!line && data.length) {
          const message = data.join("\n").trim();
          data.length = 0;
          if (!message) continue;
          const response = jsonValue.parse(JSON.parse(message));
          if (matches(response, id)) return response;
        }
      }
    }
    if (!events) {
      const response = jsonValue.parse(JSON.parse(buffer + decoder.decode()));
      if (!stream || matches(response, id)) return response;
    }
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) throw error;
  }
  problem(502, "API_FORMAT");
}
