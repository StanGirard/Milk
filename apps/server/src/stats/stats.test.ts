import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { Pool } from "pg";
import { cluster } from "../../../../tests/auth/cluster.js";
import { migrate } from "../base/index.js";
import { registerStats, type StatsResponse } from "./index.js";

function createTestApp(env: NodeJS.ProcessEnv, row: StatsResponse = {
  total_users: 12,
  new_users_1d: 1,
  new_users_7d: 4,
  active_users_1d: 3,
  active_users_7d: 8,
}) {
  const app = new Hono();
  const pool = {
    query: async () => ({ rows: [row] }),
  } as unknown as Pick<Pool, "query">;
  registerStats(app, pool, env);
  return app;
}

test("GET /api/stats returns 401 when STATS_TOKEN is unset or empty", async () => {
  for (const env of [{}, { STATS_TOKEN: "" }]) {
    const app = createTestApp(env);
    const res = await app.request("/api/stats", {
      headers: { Authorization: "Bearer anything" },
    });
    assert.equal(res.status, 401);
  }
});

test("GET /api/stats returns 401 without token or with wrong token", async () => {
  const app = createTestApp({ STATS_TOKEN: "secret-stats-token" });

  const missing = await app.request("/api/stats");
  assert.equal(missing.status, 401);

  const wrong = await app.request("/api/stats", {
    headers: { Authorization: "Bearer wrong-token" },
  });
  assert.equal(wrong.status, 401);

  const nonBearer = await app.request("/api/stats", {
    headers: { Authorization: "Basic secret-stats-token" },
  });
  assert.equal(nonBearer.status, 401);
});

test("GET /api/stats returns 200 with expected JSON shape when authorized", async () => {
  const expected: StatsResponse = {
    total_users: 42,
    new_users_1d: 2,
    new_users_7d: 7,
    active_users_1d: null,
    active_users_7d: null,
  };
  const app = createTestApp({ STATS_TOKEN: "secret-stats-token" }, expected);

  const res = await app.request("/api/stats", {
    headers: { Authorization: "Bearer secret-stats-token" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.deepEqual(body, expected);
});

test("GET /api/stats counts users in PostgreSQL by creation time", async t => {
  const pool = cluster(t);
  await migrate(pool);
  await pool.query(`INSERT INTO public."user"(id, name, email, "createdAt") VALUES
    ('a', 'A', 'a@example.org', now() - interval '1 hour'),
    ('b', 'B', 'b@example.org', now() - interval '3 days'),
    ('c', 'C', 'c@example.org', now() - interval '30 days')`);
  const app = new Hono();
  registerStats(app, pool, { STATS_TOKEN: "secret-stats-token" });
  const res = await app.request("/api/stats", { headers: { Authorization: "Bearer secret-stats-token" } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    total_users: 3, new_users_1d: 1, new_users_7d: 2, active_users_1d: null, active_users_7d: null,
  });
});
