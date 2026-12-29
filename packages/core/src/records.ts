import { z } from "zod";

// Zod silently skips own __proto__ keys. Inspect the original object before
// parsing, including objects reached through arrays in arbitrary JSON.
function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Object.hasOwn(value, "__proto__")) return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === null || proto === Object.prototype) &&
    Reflect.ownKeys(value).length === Object.keys(value).length;
}

export function record<V extends z.ZodType>(key: z.ZodString, value: V) {
  const schema = z.record(key, value);
  return z.custom<z.input<typeof schema>>(isRecord, "Expected a lossless JSON object")
    .pipe(schema);
}

// A structured clone may be compact even when its JSON expansion is huge.
// Count compact UTF-8 JSON, without ever stringifying a container.
const maxPortBytes = 10 * 1024 * 1024;
const encoder = new TextEncoder();
function scalarBytes(value: string | number | boolean | null): number {
  if (typeof value !== "string") return JSON.stringify(value).length;
  if (value.length > maxPortBytes) return Infinity;
  return encoder.encode(JSON.stringify(value)).length;
}

export function isJson(value: unknown, limit = Infinity): boolean {
  return measure(value, limit) !== undefined;
}

// Exact compact UTF-8 bytes for diagnostics, even if several report columns
// select the same subtree. Never materialize its repeated serialization.
export function jsonByteLength(value: unknown) {
  return measure(value, Number.MAX_SAFE_INTEGER);
}

function measure(value: unknown, limit: number): number | undefined {
  // null marks an active ancestor. Completed subtrees cache their expanded
  // byte cost so each edge is charged but each container is walked just once.
  const sizes = new Map<object, number | null>();
  const pending: Array<{ value: unknown; start?: number }> = [{ value }];
  let bytes = 0;
  while (pending.length) {
    if (bytes > limit) return;
    const { value: item, start } = pending.pop()!;
    if (item === null || typeof item === "string" || typeof item === "boolean" ||
        (typeof item === "number" && Number.isFinite(item))) {
      if (limit !== Infinity) bytes += scalarBytes(item);
      continue;
    }
    if (typeof item !== "object") return;
    if (start !== undefined) {
      sizes.set(item, bytes - start);
      continue;
    }
    const cached = sizes.get(item);
    if (cached === null) return;
    if (cached !== undefined) {
      if (limit !== Infinity) bytes += cached;
      continue;
    }

    sizes.set(item, null);
    pending.push({ value: item, start: bytes });
    bytes += 2; // Brackets or braces.
    if (Array.isArray(item)) {
      if (Reflect.ownKeys(item).length !== item.length + 1) return;
      bytes += Math.max(0, item.length - 1);
      if (bytes > limit) return;
      for (let i = 0; i < item.length; i++) {
        if (!Object.hasOwn(item, i)) return;
        pending.push({ value: item[i] });
      }
    } else {
      if (!isRecord(item)) return;
      const keys = Object.keys(item);
      bytes += Math.max(0, keys.length - 1);
      for (const key of keys) {
        if (limit !== Infinity) bytes += scalarBytes(key) + 1; // Colon.
        if (bytes > limit) return;
        pending.push({ value: item[key] });
      }
    }
  }
  return bytes <= limit ? bytes : undefined;
}

type Json = z.infer<z.ZodJSONSchema>;
type Row = Record<string, Json>;
export const jsonValue = z.custom<Json>(
  (value) => isJson(value), "Expected lossless JSON without cycles or __proto__ keys",
);
export const jsonObject = record(z.string(), jsonValue);

// Validate the complete field together, including sharing across rows or filters.
export const isPortJson = (value: unknown) => isJson(value, maxPortBytes);
export const portJsonError = "Expected lossless JSON up to 10 MiB";
export const portData = z.custom<Json>(isPortJson, portJsonError);
// After isPortJson validates every container, only the row shape remains.
const isRow = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value);
export const portInput = z.custom<Row>((value) => isRow(value) && isPortJson(value), portJsonError);
export const portValues = z.custom<Row | Row[]>((value) =>
  isPortJson(value) && (Array.isArray(value) ? value.every(isRow) : isRow(value)), portJsonError);
