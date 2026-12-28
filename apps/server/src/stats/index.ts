import { createHash, timingSafeEqual } from "node:crypto";
import type { Hono } from "hono";
import type { Pool } from "pg";

export interface StatsResponse {
  total_users: number | null;
  new_users_1d: number | null;
  new_users_7d: number | null;
  active_users_1d: number | null;
  active_users_7d: number | null;
}

const STATS_QUERY = `
  SELECT
    (SELECT COUNT(*)::int FROM public."user") AS total_users,
    (SELECT COUNT(*)::int FROM public."user" WHERE "createdAt" >= now() - interval '1 day') AS new_users_1d,
    (SELECT COUNT(*)::int FROM public."user" WHERE "createdAt" >= now() - interval '7 days') AS new_users_7d
`;

function sha256(value: string) {
  return createHash("sha256").update(value).digest();
}

function authorized(header: string | undefined, expected: string | undefined) {
  if (!expected || !header || !header.startsWith("Bearer ")) return false;
  const provided = header.slice("Bearer ".length);
  if (!provided) return false;
  return timingSafeEqual(sha256(provided), sha256(expected));
}

export function registerStats(app: Hono, pool: Pick<Pool, "query">, env: NodeJS.ProcessEnv = process.env) {
  app.get("/api/stats", async c => {
    c.header("Cache-Control", "no-store");
    if (!authorized(c.req.header("Authorization"), env.STATS_TOKEN)) {
      return c.json({ error: { code: "UNAUTHORIZED", message: "Unauthorized" } }, 401);
    }
    const { rows } = await pool.query<Pick<StatsResponse, "total_users" | "new_users_1d" | "new_users_7d">>(STATS_QUERY);
    const row = rows[0];
    return c.json<StatsResponse>({
      total_users: row?.total_users ?? null,
      new_users_1d: row?.new_users_1d ?? null,
      new_users_7d: row?.new_users_7d ?? null,
      // Milk disables session refresh on /me and does not track per-request last_seen_at.
      active_users_1d: null,
      active_users_7d: null,
    });
  });
}
