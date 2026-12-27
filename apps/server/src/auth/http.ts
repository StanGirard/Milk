import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";

const errors = {
  400: ["invalid_request", "Invalid request"],
  401: ["unauthorized", "Authentication failed"],
  403: ["forbidden", "Access denied"],
  404: ["not_found", "Resource not found"],
  409: ["conflict", "Workspace requires an active administrator"],
  429: ["rate_limited", "Too many attempts"],
  503: ["unavailable", "Authentication unavailable"],
} as const;

export function fail(status: keyof typeof errors, reason?: "invalid_current_password"): never {
  const [code, message] = reason ? [reason, "Incorrect current password"] : errors[status];
  throw new HTTPException(status, {
    message,
    res: Response.json({ error: { code, message } }, {
      status, headers: { "Cache-Control": "no-store" },
    }),
  });
}

export function requireBrowser(c: Context, publicOrigin: string) {
  if (c.req.header("Authorization") !== undefined) fail(403);
  if (!["GET", "HEAD"].includes(c.req.method) && c.req.header("Origin") !== publicOrigin) fail(403);
}

export function param(c: Context, key: string) {
  const value = c.req.param(key);
  if (!value || value.includes("\0")) fail(400);
  return value;
}

export async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const text = await c.req.text();
  if (text && c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    fail(400);
  }
  let value: unknown;
  try {
    value = text ? JSON.parse(text) : {};
  } catch {
    fail(400);
  }
  const result = schema.safeParse(value);
  if (!result.success || Object.values(result.data as object).some(
    field => typeof field === "string" && field.includes("\0"),
  )) fail(400);
  return result.data;
}

// Bound both work and map size even if every request uses a different email.
// No trust in caller-controlled forwarding headers. Anyone can spend the
// shared total, so only raise it where a rejected request costs little.
export function attemptLimit(shared = 100) {
  let reset = 0;
  let total = 0;
  const attempts = new Map<string, number>();
  return (email: string) => {
    const now = Date.now();
    if (now >= reset) {
      reset = now + 60_000;
      attempts.clear();
      total = 0;
    }
    const key = email.toLowerCase();
    const count = attempts.get(key) ?? 0;
    if (total >= shared || count >= 10) fail(429);
    total++;
    attempts.set(key, count + 1);
  };
}
