import aws4 from "aws4";
import { MAX_FILE_BYTES, type S3Keys, type S3Settings } from "../../../../packages/core/src/index.js";
import { endpoint, openClient } from "../connections/network.js";
import { problem, ServiceError } from "./common.js";

export type ObjectStore = (settings: S3Settings, keys: S3Keys, appId: string, id: string,
  method: "PUT" | "GET" | "DELETE", content?: Buffer) => Promise<Buffer>;

// The bucket is private. Keys are server-generated and scoped to the opaque
// app ID. No object names, signatures, redirects or URLs reach the browser.
export function s3(connect = openClient): ObjectStore {
  return async (settings, keys, appId, id, method, content) => {
    const url = endpoint(settings.endpoint);
    const path = "/" + settings.bucket + "/milk/" + encodeURIComponent(appId) + "/" + id;
    const signed = aws4.sign({
      service: "s3", host: url.host, region: settings.region, path, method, body: content,
      headers: content ? { "Content-Type": "application/octet-stream" } : {},
    }, keys);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(signed.headers!)) {
      if (value !== undefined) headers[name] = String(value);
    }
    const client = connect(url);
    try {
      const { statusCode, body } = await client.request({
        path, method, headers, body: content, signal: AbortSignal.timeout(9000),
      });
      if (statusCode < 200 || statusCode >= 300) {
        await body.dump({ limit: 32768 }).catch(() => {});
        if (statusCode === 404 && method === "GET") problem(404, "OBJECT_MISSING");
        if ([400, 401, 403, 404].includes(statusCode)) problem(400, "S3_ACCESS");
        problem(502, "S3_UNAVAILABLE");
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of body) {
        size += chunk.length;
        if (size > MAX_FILE_BYTES) problem(413, "FILE_TOO_LARGE");
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, size);
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      problem(502, "S3_UNAVAILABLE");
    } finally {
      await client.destroy();
    }
  };
}
