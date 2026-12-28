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
    (SELECT COUNT(*)::int FROM public."user" WHERE "createdAt" >= now() - interval '7 days') AS new_users_7d,
    (SELECT COUNT(DISTINCT user_id)::int FROM (
      SELECT "userId" AS user_id FROM public."session" WHERE "updatedAt" >= now() - interval '1 day'
      UNION
      SELECT actor_id AS user_id FROM milk.audit WHERE actor_id IS NOT NULL AND created_at >= now() - interval '1 day'
    ) a1) AS active_users_1d,
    (SELECT COUNT(DISTINCT user_id)::int FROM (
      SELECT "userId" AS user_id FROM public."session" WHERE "updatedAt" >= now() - interval '7 days'
      UNION
      SELECT actor_id AS user_id FROM milk.audit WHERE actor_id IS NOT NULL AND created_at >= now() - interval '7 days'
    ) a7) AS active_users_7d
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
    const { rows } = await pool.query<StatsResponse>(STATS_QUERY);
    const row = rows[0];
    return c.json<StatsResponse>({
      total_users: row?.total_users ?? null,
      new_users_1d: row?.new_users_1d ?? null,
      new_users_7d: row?.new_users_7d ?? null,
      active_users_1d: row?.active_users_1d ?? null,
      active_users_7d: row?.active_users_7d ?? null,
    });
  });
}
