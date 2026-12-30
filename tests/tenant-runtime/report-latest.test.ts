import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { escapeIdentifier } from "pg";
import { latestReportRead } from "../../packages/core/src/report-query.js";
import { serviceGuide } from "../../packages/core/src/service-guide.js";
import { createClient } from "../../packages/sdk/src/client.js";
import { MilkError } from "../../packages/sdk/src/transport.js";
import { fixture, project } from "./fixture.js";

test("the Studio and CLI/MCP report recipe reads one job through a year of hourly data", async t => {
  const { owner, pool } = await fixture(t);
  const input = project("charts");
  const tables = { traffic: { visibility: "report", columns: { visitors: "number" } } };
  input.source["schema.yaml"] = Buffer.from(JSON.stringify({ tables })).toString("base64");
  const { revisionId } = await owner.request("deploy", "POST", input);
  const { rows: [db] } = await pool.query<{ schema_name: string }>(
    "select schema_name from milk.environments where revision_id=$1", [revisionId]);
  const table = escapeIdentifier(db.schema_name) + ".traffic";
  const milk = createClient({
    async request(op, args) {
      const { ok, error, data } = await owner.request("apps/charts/runtime", "POST",
        { revisionId, request: { id: "latest", op, args } });
      if (!ok) throw new MilkError(error.code, error.message);
      return data;
    },
  });
  const read = async (name: string) => {
    const { data, error } = await milk.from("traffic").select().eq("user_id", "job/" + name)
      .order("created_at", { ascending: false }).range(0, 0);
    assert.equal(error, null);
    return data.map(row => row.visitors);
  };
  const snippet = latestReportRead("traffic", "sync_stats");
  assert.equal(snippet, 'await milk.from("traffic").select().eq("user_id", "job/sync_stats")' +
    '.order("created_at", { ascending: false }).range(0, 0)');
  assert.ok(serviceGuide.includes(snippet));
  assert.match(readFileSync("docs/dashboard.md", "utf8"),
    /\.eq\("user_id", "job\/sync_stats"\)\s*\.order\("created_at", \{ ascending: false \}\)\.range\(0, 0\)/);
  let start = 1;
  for (const n of [1000, 1001, 8760]) {
    await pool.query(`insert into ${table} (user_id, created_at, visitors)
      select 'job/sync_stats', timestamptz '2025-01-01 00:00:00Z' + i * interval '1 hour', i
      from generate_series($1::int,$2::int) i`, [start, n]);
    assert.deepEqual(await read("sync_stats"), [n]);
    start = n + 1;
  }
  await pool.query(`insert into ${table} (user_id, created_at, visitors)
    values ('job/other','2026-01-01 01:00:00Z',42)`);
  assert.deepEqual(await read("sync_stats"), [8760]);
  assert.deepEqual(await read("other"), [42]);
  assert.deepEqual(await read("empty"), []);
});
