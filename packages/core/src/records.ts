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

// Use an explicit stack so deeply nested port data produces a validation
// result rather than exhausting the call stack. Shared children are valid.
export function isJson(value: unknown): boolean {
  const ancestors = new Set<object>();
  const pending: Array<{ value: unknown; leaving?: boolean }> = [{ value }];
  while (pending.length) {
    const { value: item, leaving } = pending.pop()!;
    if (item === null || typeof item === "string" || typeof item === "boolean" || Number.isFinite(item)) continue;
    if (typeof item !== "object") return false;
    if (leaving) {
      ancestors.delete(item);
      continue;
    }
    if (ancestors.has(item)) return false;
    ancestors.add(item);
    pending.push({ value: item, leaving: true });
    if (Array.isArray(item)) {
      if (Reflect.ownKeys(item).length !== item.length + 1) return false;
      for (let i = 0; i < item.length; i++) {
        if (!Object.hasOwn(item, i)) return false;
        pending.push({ value: item[i] });
      }
    } else {
      if (!isRecord(item)) return false;
      for (const child of Object.values(item)) pending.push({ value: child });
    }
  }
  return true;
}

export const jsonValue = z.custom<z.infer<z.ZodJSONSchema>>(
  isJson, "Expected lossless JSON without cycles or __proto__ keys",
);
export const jsonObject = record(z.string(), jsonValue);
