import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Context } from "hono";

const brotli = promisify(brotliCompress);
const deflate = promisify(gzip);
type Encoding = "br" | "gzip";
type Representation = { bytes: Buffer<ArrayBuffer>; encoding?: Encoding };

// Never compress runtime data, API responses, or pages that mix account
// data with attacker-controlled input. Only use this for static file bytes.
export function encoding(header?: string, onlyBrotli = false): Encoding | undefined {
  if (!header) return;
  const quality = new Map<string, number>();
  for (const token of header.toLowerCase().split(",")) {
    const match = /^\s*(br|gzip|\*)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/.exec(token);
    if (match) quality.set(match[1], Number(match[2] ?? 1));
  }
  const br = quality.get("br") ?? quality.get("*") ?? 0;
  const gz = onlyBrotli ? 0 : quality.get("gzip") ?? quality.get("*") ?? 0;
  if (br || gz) return br >= gz ? "br" : "gzip";
}

export function variant(c: Context, type: string) {
  if (!/^(text\/|image\/svg\+xml|application\/(?:json|wasm))/.test(type)) return;
  c.header("Vary", "Accept-Encoding");
  return encoding(c.req.header("Accept-Encoding"));
}

// Shared by all calls to one route group. Keys refer to immutable releases or
// content hashes. Entries contain only the file, never a request, grant or CSP.
export function representations(budget: number) {
  const values = new Map<string, Representation>();
  let total = 0;
  let active = 0;
  function get(key: string) {
    const existing = values.get(key);
    if (existing) {
      values.delete(key);
      values.set(key, existing);
    }
    return existing;
  }
  async function prepare(key: string, bytes: Buffer<ArrayBuffer>, format?: Encoding): Promise<Representation> {
    let entry: Representation = { bytes };
    if (format && bytes.length >= 1024) {
      // Preserve throughput during cold starts with many distinct files.
      if (active >= 8) return entry;
      active++;
      try {
        const packed = format === "br"
          ? await brotli(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
          : await deflate(bytes, { level: 5 });
        if (packed.length < bytes.length) entry = { bytes: packed, encoding: format };
      } finally {
        active--;
      }
    }
    if (entry.bytes.length <= Math.min(budget, 1024 * 1024) && key.length <= 1024 && !values.has(key)) {
      while (values.size && (values.size >= 512 || total + entry.bytes.length > budget)) {
        const first = values.keys().next().value!;
        total -= values.get(first)!.bytes.length;
        values.delete(first);
      }
      values.set(key, entry);
      total += entry.bytes.length;
    }
    return entry;
  }
  return { get, prepare };
}

export function respond(c: Context, entry: Representation) {
  if (entry.encoding) c.header("Content-Encoding", entry.encoding);
  return c.body(entry.bytes);
}

const shared = representations(4 * 1024 ** 2);

export async function publicFile(c: Context, type: string, bytes: Buffer<ArrayBuffer>) {
  const format = variant(c, type);
  const digest = createHash("sha256").update(bytes).digest("base64url");
  const tag = 'W/"' + digest + '"';
  c.header("ETag", tag);
  const candidates = c.req.header("If-None-Match")?.split(",").map(value => value.trim());
  if (candidates?.some(candidate => candidate === tag || candidate === tag.slice(2) || candidate === "*")) {
    return c.body(null, 304);
  }
  const key = digest + ":" + format;
  return respond(c, shared.get(key) ?? await shared.prepare(key, bytes, format));
}
