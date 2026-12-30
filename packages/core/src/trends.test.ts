import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze } from "./analyze.js";
import { DbQuerySchema } from "./port.js";
import { parseMetric, parseTrend } from "./trends.js";

const source = { table: "history", column: "visitors", job: "sync_stats" };
const latest = { ...source, operation: "latest" };

test("measurements accept bare job names and minutes, preserving the original freshness attribute", () => {
  const metric = parseMetric({ ...latest, "stale-after": "90", compare: "" });
  assert.equal(metric?.job, source.job);
  assert.equal(metric?.live, true);
  assert.equal(metric?.freshness, 90);
  assert.deepEqual(metric, parseMetric({ ...latest, freshness: "90", compare: "" }));
  assert.equal(parseTrend({ ...source, points: "2", live: "false" })?.live, undefined);
  assert.equal(parseTrend({ ...source, period: "7d", "stale-after": "90" })?.freshness, 90);
  const plain = parseTrend({ table: "history", column: "visitors", freshness: "180" });
  assert.equal(plain?.freshness, 180);
  assert.equal(plain?.live, undefined);
  assert.equal(plain?.job, undefined);
  for (const minutes of ["", "0", "1.5", "-1", "90m", "1000000"]) {
    assert.equal(parseMetric({ ...latest, "stale-after": minutes }), undefined);
    assert.equal(parseTrend({ ...source, "stale-after": minutes }), undefined);
  }
  assert.equal(parseMetric({ ...latest, freshness: "60", "stale-after": "90" }), undefined);
});

test("job filters and point windows fail closed in HTML and on the runtime port", () => {
  const query = { action: "series", table: source.table };
  const points = { mode: "points", operation: "latest", column: source.column, job: source.job, points: 90 };
  const valid = (series: object) => DbQuerySchema.safeParse({ ...query, series }).success;
  assert.ok(valid(points));
  assert.ok(valid({ mode: "metric", operation: "count", job: source.job }));
  for (const job of ["", "job/sync_stats", "Sync", "a-b", "a ", "a".repeat(64), "constructor", "prototype"]) {
    assert.equal(parseMetric({ ...latest, job }), undefined);
    assert.equal(parseTrend({ ...source, job }), undefined);
    assert.equal(valid({ ...points, job }), false);
  }
  for (const bad of [{ points: 1 }, { points: 91 }, { points: 3.5 }, { points: undefined }, { compare: true },
    { days: 7 }, { operation: "sum" }, { column: undefined }, { mode: "metric" }, { mode: "daily", days: 7 },
    { job: null }, { user_id: "job/other" }]) assert.equal(valid({ ...points, ...bad }), false);
  assert.equal(DbQuerySchema.safeParse({ ...query, series: points, filters: [{ column: "user_id", value: "job/other" }] }).success, false);
});

test("HTML diagnostics identify the report table, job or threshold to correct", () => {
  const html = '<script src="/sdk.js"></script>\n' +
    '<milk-trend table="history" column="visitors" job="sync_stats" points="10"></milk-trend>\n' +
    '<milk-metric table="history" column="visitors" job="sync_stats" operation="latest" stale-after="90"></milk-metric>';
  const check = (visibility: "team" | "personal" | "report", page = html) => analyze({
    manifest: { app: "acme", frontend: "web", ...(visibility === "report" && { services: {
      database: { schema: "schema.yaml" }, jobs: {
        sync_stats: { cron: "0 * * * *", action: { type: "insert", table: "history", values: { visitors: 1 } } },
        sync_views: { cron: "5 * * * *", action: { type: "insert", table: "history", values: { visitors: 2 } } },
      },
    } }) }, assets: { "index.html": Buffer.from(page).toString("base64") },
  }, { tables: { history: { visibility, columns: { visitors: "number" } } } });
  assert.deepEqual(check("report"), []);
  const warnings = check("report", html.replace(' job="sync_stats"', "").replace("sync_stats", "sync_retired"));
  assert.deepEqual(warnings.map(d => [d.line, d.code, d.severity]), [[2, "REPORT_SOURCE", "warning"], [3, "REPORT_SOURCE", "warning"]]);
  assert.match(warnings[0].message, /Several jobs/);
  assert.match(warnings[1].message, /sync_retired.*history/);
  assert.match(check("report", html.replace("sync_stats", "job/sync_stats"))[0].message, /bare job name/);
  assert.match(check("report", html.replace("90", "0"))[0].message, /stale-after/);
  for (const scope of ["personal", "team"] as const) {
    assert.deepEqual(check(scope).map(d => [d.code, d.line, d.severity]), [["INVALID_TREND", 2, "error"], ["INVALID_METRIC", 3, "error"]]);
  }
});
