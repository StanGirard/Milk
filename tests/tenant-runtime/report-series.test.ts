import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeIdentifier } from "pg";
import type { DbQuery } from "../../packages/core/src/port.js";
import { fixture, project } from "./fixture.js";

test("report series scope the latest values, comparisons and UTC buckets to one job before limiting", async t => {
  const { owner, invite, pool, api } = await fixture(t);
  const peer = await invite("reader");
  const input = project("history");
  const columns = { visitors: "number", name: "text" };
  const tables = {
    history: { visibility: "report", columns },
    notes: { visibility: "team", columns },
    personal: { visibility: "personal", columns },
  };
  input.source["schema.yaml"] = Buffer.from(JSON.stringify({ tables })).toString("base64");
  const { revisionId } = await owner.request("deploy", "POST", input);
  await owner.request("apps/history/members/" + peer.id, "PUT", { role: "viewer" });
  const { rows: [db] } = await pool.query<{ schema_name: string; app_id: string }>(
    "select schema_name,app_id from milk.environments where revision_id=$1", [revisionId]);
  const table = escapeIdentifier(db.schema_name) + ".history";
  const scope = { actorId: peer.id, appId: db.app_id, environment: "production" as const, revisionId };
  const latest = { mode: "metric", operation: "latest", column: "visitors", job: "sync_stats" } as const;
  type Series = NonNullable<DbQuery["series"]>;
  const read = (series: Series, table = "history") => api.query({ ...scope, query: { action: "series", table, series } });
  const values = async (series: Series) => (await read(series)).map(row => [row.bucket, row.value]);
  const today = "(date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')";
  await pool.query(`insert into ${table} (user_id, created_at, visitors) values
    ('job/other', ${today} - interval '1 hour', 42),
    ('job/sync_stats_extra', ${today} - interval '2 hours', 99)`);
  let start = 1;
  for (const n of [1001, 8760]) {
    await pool.query(`insert into ${table} (user_id,created_at,visitors)
      select 'job/sync_stats', ${today} - interval '400 days' + i * interval '1 hour', i
      from generate_series($1::int,$2::int) i`, [start, n]);
    assert.deepEqual(await values({ ...latest, compare: true }), [[0, n], [1, n - 1]]);
    assert.deepEqual(await values({ ...latest, mode: "points", points: 2 }), [[0, n], [1, n - 1]]);
    assert.deepEqual(await values({ ...latest, job: "other" }), [[0, 42]]);
    assert.deepEqual(await values({ ...latest, job: "empty" }), []);
    assert.deepEqual(await values({ ...latest, job: undefined }), [[0, 42]]);
    start = n + 1;
  }
  // Two observations at the same instant, then a later row for an unrelated
  // field. A measured zero is valid and keeps its own observation time.
  await pool.query(`insert into ${table} (id,user_id,created_at,visitors) values
    ('00000000-0000-4000-8000-000000000001','job/sync_stats', ${today} - interval '1 day', 7),
    ('00000000-0000-4000-8000-000000000002','job/sync_stats', ${today} - interval '1 day', 0),
    (default,'job/sync_stats', ${today} - interval '12 hours', null),
    (default,'job/sync_stats', ${today} - interval '3 days', 5),
    (default,'job/sync_stats', ${today} - interval '7 days', 100)`);
  assert.deepEqual(await values({ ...latest, mode: "points", points: 3 }), [[0, 0], [1, 7], [2, 5]]);
  const [last] = await read(latest);
  assert.deepEqual(Object.keys(last).sort(), ["bucket", "created_at", "value"]);
  assert.equal(last.value, 0);
  assert.match(String(last.created_at), /T00:00:00\.000Z$/);
  const daily = { ...latest, mode: "daily", days: 7 } as const;
  assert.deepEqual(await values(daily), [[3, 5], [1, 0]]);
  assert.deepEqual(await values({ ...daily, operation: "sum" }), [[3, 5], [1, 7]]);
  assert.deepEqual(await values({ ...latest, operation: "sum", days: 7, compare: true }), [[1, 100], [0, 12]]);
  assert.deepEqual(await values({ mode: "metric", operation: "count", job: "sync_stats" }), [[0, 8765]]);
  assert.deepEqual(await values({ mode: "metric", operation: "count", job: "empty" }), []);
  const request = { id: "history", op: "db.query", args: { action: "series", table: "history", series: latest } };
  const live = await peer.request("apps/history/runtime", "POST", { revisionId, request });
  assert.deepEqual(live.data, [last]);
  const draft = await owner.request("deploy", "POST", { ...input, version: 1, mode: "draft" });
  const preview = await owner.request("apps/history/runtime", "POST", { revisionId: draft.revisionId, request });
  assert.deepEqual(preview.data, []);
  await peer.request("apps/history/runtime", "POST", { revisionId: draft.revisionId, request }, 403);
  await assert.rejects(read({ ...latest, column: "name" }), { code: "INVALID_DATA" });
  for (const table of ["notes", "personal"]) {
    await assert.rejects(read(latest, table), { code: "INVALID_DATA" });
    await assert.rejects(read({ ...latest, mode: "points", points: 2 }, table), { code: "INVALID_DATA" });
  }
  const { shareId } = await owner.request("apps/history/public-access", "PUT",
    { revisionId, version: 1, shareId: null, fields: { notes: ["visitors"] } });
  for (const table of ["notes", "history"]) {
    await assert.rejects(api.query({ ...scope, actorId: "public", publicShare: shareId,
      query: { action: "series", table, series: latest } }), { code: "INVALID_DATA" });
  }
  await owner.request("apps/history/members/" + peer.id, "DELETE");
  await assert.rejects(read(latest), { code: "NO_DATABASE" });
});
