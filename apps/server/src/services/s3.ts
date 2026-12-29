import aws4 from "aws4";
import { awsEndpoint, MAX_FILE_BYTES, type S3Keys, type S3Settings } from "../../../../packages/core/src/index.js";
import { endpoint, openClient } from "../connections/network.js";
import { problem, ServiceError } from "./common.js";

export type ObjectStore = (settings: S3Settings, keys: S3Keys, appId: string, id: string,
  method: "PUT" | "GET" | "DELETE", content?: Buffer) => Promise<Buffer>;

function sign(url: URL, region: string, path: string, method: string, keys: S3Keys, content?: Buffer, type?: string) {
  const request = aws4.sign({
    service: "s3", host: url.host, region, path, method, body: content,
    headers: content && type ? { "Content-Type": type } : {},
  }, keys);
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers!)) {
    if (value !== undefined) headers[name] = String(value);
  }
  return headers;
}

export type BucketCreator = (settings: S3Settings, keys: S3Keys) => Promise<void>;

export function createAwsBucket(connect = openClient): BucketCreator {
  return async ({ region, bucket }, keys) => {
    const url = endpoint(awsEndpoint(region));
    const path = "/" + bucket;
    const client = connect(url);
    const signal = AbortSignal.timeout(12000);
    const send = async (method: "HEAD" | "PUT", content?: Buffer) => {
      const headers = sign(url, region, path, method, keys, content, "application/xml");
      const { statusCode, body } = await client.request({ method, path, headers, body: content, signal,
        idempotent: method === "HEAD" });
      await body.dump({ limit: 32768 }).catch(() => {});
      return statusCode;
    };
    try {
      // A repeated CreateBucket in us-east-1 can reset ACLs. Require a
      // confirmed absence even for a generated UUID and never retry a PUT.
      const current = await send("HEAD");
      if (current !== 404) {
        if (current === 200 || current === 301) problem(409, "S3_EXISTS");
        problem(400, "S3_CREATE_DENIED");
      }
      const xml = region === "us-east-1" ? undefined : Buffer.from(
        '<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' +
        "<LocationConstraint>" + region + "</LocationConstraint></CreateBucketConfiguration>");
      const status = await send("PUT", xml);
      if (status === 409) problem(409, "S3_EXISTS");
      if (status >= 400 && status < 500) problem(400, "S3_CREATE_DENIED");
      if (status !== 200) problem(502, "S3_CREATE_UNKNOWN");
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      problem(502, "S3_CREATE_UNKNOWN");
    } finally {
      await client.destroy();
    }
  };
}

// The bucket is private. Keys are server-generated and scoped to the opaque
// app ID. No object names, signatures, redirects or URLs reach the browser.
export function s3(connect = openClient): ObjectStore {
  return async (settings, keys, appId, id, method, content) => {
    const url = endpoint(settings.endpoint);
    const path = "/" + settings.bucket + "/milk/" + encodeURIComponent(appId) + "/" + id;
    const headers = sign(url, settings.region, path, method, keys, content, "application/octet-stream");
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
