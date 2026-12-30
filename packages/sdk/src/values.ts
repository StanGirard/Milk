import { MilkError, isRecord, type JsonObject } from "./transport.js";

function problem(where: string, reason: string) {
  return new MilkError("INVALID_VALUE", "Invalid value for " + where + ": " + reason);
}

// The player refuses a request it cannot validate without naming the field.
// Apply JSON semantics here so a missing field or a date works, and any other
// value fails at once by name.
function normalize(value: unknown, where: string, ancestors: object[] = []): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw problem(where, "expected a finite number, received " + value + ".");
    return value;
  }
  if (value === undefined) throw problem(where, "received undefined. Use null for a missing value.");
  if (typeof value !== "object") {
    throw problem(where, "received a " + typeof value + ". Use text, a number, a boolean, null or plain JSON.");
  }
  const tag = Object.prototype.toString.call(value).slice(8, -1);
  if (tag === "Date") {
    if (Number.isNaN((value as Date).getTime())) throw problem(where, "invalid Date.");
    return (value as Date).toISOString();
  }
  if (ancestors.includes(value)) throw problem(where, "circular structure.");
  if (ancestors.length > 200) throw problem(where, "nested too deeply.");
  const path = [...ancestors, value];
  if (Array.isArray(value)) {
    return Array.from(value, (item: unknown, i) => normalize(item, where + "[" + i + "]", path));
  }
  if (tag !== "Object") throw problem(where, "received a " + tag + ". Use plain JSON.");
  return fields(value as Record<string, unknown>, where + ".", path);
}

function fields(value: Record<string, unknown>, prefix: string, path: object[] = []) {
  const entries = Object.entries(value).filter(([, item]) => item !== undefined);
  return Object.fromEntries(entries.map(([key, item]) => [key, normalize(item, prefix + key, path)]));
}

export function writableRow(value: unknown): JsonObject {
  if (!isRecord(value)) throw problem("the row", "expected an object of columns.");
  const result = fields(value, "") as JsonObject;
  if (!Object.keys(result).length) throw problem("the row", "provide at least one column.");
  return result;
}

export function writable(values: unknown): JsonObject | JsonObject[] {
  if (!Array.isArray(values)) return writableRow(values);
  if (!values.length) throw problem("the batch", "provide at least one row.");
  return Array.from(values, writableRow);
}

export function toolInput(value: unknown): JsonObject {
  if (!isRecord(value)) throw problem("the tool input", "expected an object.");
  return fields(value, "") as JsonObject;
}
export const filterValue = (column: string, value: unknown) => normalize(value, column);
