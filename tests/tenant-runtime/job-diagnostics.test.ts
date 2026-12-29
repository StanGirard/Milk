import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  JobRunSchema, JobTestsSchema, TestedJobSchema, type ApiCatalog, type HttpIntegration, type Job,
} from "../../packages/core/src/index.js";
import { inspectSnapshot } from "../../packages/core/src/api-snapshot.js";
import { jsonByteLength } from "../../packages/core/src/records.js";
import { request as cli } from "../../packages/cli/src/api.js";
import { runDue } from "../../apps/server/src/jobs/runner.js";
import { runScript } from "../../apps/server/src/jobs/script.js";
import { ServiceError } from "../../apps/server/src/services/common.js";
import { fixture, project, random } from "./fixture.js";

const headers = { "X-Milk-Job-Diagnostics": "1" };
const size = (obj: unknown) => ({ bytes: Buffer.byteLength(JSON.stringify(obj)), limit: 65536 });
const encode = (input: unknown) => Buffer.from(JSON.stringify(input)).toString("base64");

test("the dashboard guide reduces complete reports in the same JavaScript worker as cron", async () => {
  const guide = await readFile("docs/dashboard.md", "utf8");
  const example = (name: string) => {
    const body = guide.split("```javascript\n// " + name + "\n")[1]?.split("\n```")[0];
    assert.ok(body);
    return (data: Parameters<typeof runScript>[3]) => runScript(body, new Date(0), "UTC", data);
  };
  const traffic = example("OpenSEO");
  const rows = [{ clicks: 2, impressions: 25 }, { clicks: 0, impressions: 20 }];
  assert.deepEqual(await traffic({ result: { structuredContent: { rows, complete: true } } }), { clics: 2, impressions: 45 });
  await assert.rejects(traffic({ result: { structuredContent: { rows, complete: false } } }), { code: "JOB_SCRIPT" });
  const billing = example("Pennylane");
  const items = [{ amount_before_tax: "125.40", currency: "EUR", note: "x".repeat(68000) },
    { amount_before_tax: "-0.81", currency: "EUR", note: "" }];
  assert.deepEqual(await billing({ items, has_more: false }), { total_ht_centimes: 12459, factures: 2 });
  await assert.rejects(billing({ items, has_more: true }), { code: "JOB_SCRIPT" });
  await assert.rejects(billing({ items: [{ amount_before_tax: "12.35", currency: "USD" }], has_more: false }),
    { code: "JOB_SCRIPT" });
  await assert.rejects(billing({ items: [], has_more: false, note: "x".repeat(1024 * 1024) }), { code: "JOB_SOURCE_SIZE" });
});

test("compact UTF-8 byte limit counts repeated projections and keeps a bounded declared path", () => {
  const full = { x: "é".repeat(32764) };
  assert.equal(jsonByteLength(full), 65536);
  assert.deepEqual(inspectSnapshot({ x: "x" }, { x: "text" }, full), { values: full });
  const oversized = { x: full.x + "a" };
  assert.deepEqual(inspectSnapshot({ x: "x" }, { x: "text" }, oversized), {
    error: "JOB_SIZE", size: size(oversized), excerpt: [{ path: "x", kind: "text" }],
  });
  const item = { lines: ["Île", "⚡", "with\nquotes\"\\", full.x], include: true };
  const duplicate = inspectSnapshot({ a: "$", b: "$" }, { a: "json", b: "json" }, item);
  assert.deepEqual(duplicate, {
    error: "JOB_SIZE", size: size({ a: item, b: item }), excerpt: [{ path: "$", kind: "object", count: 2 }],
  });
  const deep = inspectSnapshot({ n: "a.b.c.d.e.f.g.h" }, { n: "number" },
    { a: { b: { c: { d: { e: { f: { not_for_display: "private" } } } } } } });
  assert.ok("error" in deep && deep.error === "JOB_FIELDS");
  assert.equal(deep.excerpt?.length, 6);
  assert.deepEqual(deep.excerpt?.at(-1), { path: "a.b.c.d.e.f.g", kind: "missing" });
  assert.doesNotMatch(JSON.stringify(deep), /not_for_display|private/);
});

test("preview, manual runs and scheduled POST receipts share safe, versioned diagnostics", async t => {
  const key = random();
  const notes = "CONFIDENTIAL_EXAMPLE";
  let reply: unknown = { items: [{ hidden_label: notes, amount: "12.05" }] };
  const { pool, owner: { request }, app, jobContext } = await fixture(t, {
    async externalApi() {
      if (reply instanceof Error) throw reply;
      return reply;
    },
  });
  const definition: HttpIntegration = { kind: "http", origin: "https://metrics.example", auth: "bearer", actions: [
    { name: "items", title: "Stats", method: "POST", path: "/stats", fields: [], execution: "scheduled" },
    { name: "bills", title: "Bills", method: "GET", path: "/bills", fields: [], execution: "scheduled" },
  ] };
  await request("integrations", "POST", { definition, label: "Stats", key });
  const pkg = project("reports");
  const path = "apps/reports";
  const hourly = (action: Job["action"]) => ({ cron: "0 * * * *", action });
  const read = { type: "api_snapshot", table: "history", api: "items", method: "POST" } as const;
  const jobs = {
    total: hourly({ ...read, fields: { total: "items.0.amount" } }),
    snapshot: hourly({ ...read, fields: { payload: "$" } }),
    bills: hourly({ ...read, api: "bills", method: "GET", fields: { payload: "$" } }),
    script: hourly({ type: "script", table: "history", code: "return { payload: 'é'.repeat(32768) }" }),
    narrowed: hourly({ ...read, fields: { total: "items.length" } }),
    broken: hourly({ type: "script", table: "history", code: "const x = null;\nreturn { total: x.unavailable }" }),
  };
  const manifest = { ...pkg.manifest, services: { ...pkg.manifest.services, api: ["items", "bills"], jobs } };
  const tables = { history: { visibility: "report", columns: { total: "number", payload: "json" } } };
  const { revisionId } = await request("deploy", "POST", { ...pkg, manifest, mode: "draft", source: {
    ...pkg.source, "milk.yaml": encode(manifest), "schema.yaml": encode({ tables }),
  } });
  const { management }: ApiCatalog = await request("integrations");
  const [{ id, revision }] = management!.integrations;
  await request("integrations/" + id + "/apps/reports", "PUT",
    { revision, appId: management!.apps[0].id, allow: ["items", "bills"] });

  const tests = path + "/job-tests/" + revisionId;
  const check = async (name: string) => {
    const { tests: list, version } = JobTestsSchema.parse(await request(tests));
    const stamp = list.find(x => x.name === name)!.stamp;
    const run = await request(tests + "/" + name, "POST", { version, stamp, confirm: true, confirmPost: true }, 200, headers);
    return TestedJobSchema.parse(run).test.result!;
  };
  const mismatch = { column: "total", path: "items.0.amount", expected: "number", actual: "text" };
  const shape = [
    { path: "$", kind: "object", count: 1 }, { path: "items", kind: "array", count: 1 },
    { path: "items.0", kind: "object", count: 2 }, { path: "items.0.amount", kind: "text" },
  ];
  assert.deepEqual(await check("total"), { ok: false, error: "JOB_FIELDS", detail: mismatch, excerpt: shape });
  const { token } = await request("tokens", "POST", { name: "Inspect" });
  const origin = "https://milk.example";
  const target = { slug: "reports", revisionId };
  const wire = t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => app.request(url, init));
  const fromCli = (await cli(origin, "jobTests", {}, target, token)).tests.find(x => x.name === "total")!;
  assert.deepEqual(fromCli.result, { ok: false, error: "JOB_FIELDS", detail: mismatch, excerpt: shape });
  assert.ok(!fromCli.stamp && !fromCli.target);
  const authorized = await cli(origin, "jobTests", {}, target, token, { intent: "test" });
  const stamp = authorized.tests.find(x => x.name === "total")!.stamp!;
  const checked = await cli(origin, "testJob", { version: authorized.version, stamp, confirm: true, confirmPost: true },
    { ...target, job: "total" }, token, { intent: "test" });
  assert.deepEqual(checked.test.result, fromCli.result);
  assert.deepEqual(checked.sample, []);
  assert.ok(!checked.test.stamp && !checked.test.target);
  const old = JobTestsSchema.parse(await request(tests));
  assert.deepEqual(old.tests.find(x => x.name === "total")?.result, { ok: false, error: "JOB_FIELDS", detail: mismatch });
  // An older server may replace the receipt without clearing the new column.
  await pool.query("update milk.job_tests set token=gen_random_uuid() where name='total'");
  const refreshed = await cli(origin, "jobTests", {}, target, token);
  assert.deepEqual(refreshed.tests.find(x => x.name === "total")?.result, { ok: false, error: "JOB_FIELDS", detail: mismatch });
  const large = { items: [{ hidden_label: notes, amount: "é".repeat(33000) }] };
  const projected = size({ payload: large });
  reply = large;
  const simulated = await check("snapshot");
  assert.deepEqual(simulated, { ok: false, error: "JOB_SIZE", size: projected,
    excerpt: [{ path: "$", kind: "object", count: 1 }] });
  assert.equal((await pool.query("select from milk.job_runs")).rowCount, 0);
  assert.deepEqual(await check("script"), { ok: false, error: "JOB_SIZE", size: size({ payload: "é".repeat(32768) }) });

  const promoted = await request("revisions/" + revisionId + "/promote", "POST", { version: 0 },
    200, { "X-Milk-Schedules": "confirm-post" });
  assert.equal(promoted.schedules.find((s: { name: string }) => s.name === "total").reason, "started");
  const run = async (name: string) => JobRunSchema.parse(await request(path + "/jobs/" + name + "/run",
    "POST", { version: 1 }, 200, headers));
  const largeRun = await run("snapshot");
  assert.equal(largeRun.error, "JOB_SIZE");
  assert.deepEqual(largeRun.size, projected);
  assert.equal(largeRun.rows, 0);
  assert.equal((await run("script")).size?.bytes, size({ payload: "é".repeat(32768) }).bytes);
  assert.deepEqual((await run("broken")).fault, { line: 2, type: "TypeError" });
  assert.equal((await run("narrowed")).rows, 1, "the size limit is applied after projection");
  const tasks = path + "/jobs";
  await request(tasks + "/total", "PATCH", { enabled: true, version: 1 });
  await pool.query("update milk.jobs set next_run=clock_timestamp()-interval '2 seconds' where name='total'");
  reply = { items: [] };
  const scheduled = await runDue(pool, jobContext);
  assert.equal(scheduled?.trigger, "schedule");
  assert.equal(scheduled.error, "JOB_FIELDS");
  assert.deepEqual(scheduled.detail, { ...mismatch, actual: "missing" });
  assert.deepEqual(scheduled.excerpt?.slice(-2), [
    { path: "items", kind: "array", count: 0 }, { path: "items.0", kind: "missing" },
  ]);
  const { runs } = await cli(origin, "jobs", {}, target.slug, token);
  wire.mock.restore();
  assert.deepEqual(runs.find(r => r.id === scheduled.id), scheduled);
  assert.deepEqual(runs.find(r => r.id === largeRun.id), largeRun);
  const legacy = await request(tasks);
  assert.ok(legacy.runs.every((r: object) => !("size" in r || "detail" in r || "excerpt" in r || "fault" in r)));
  assert.doesNotMatch(JSON.stringify([runs, (await pool.query("select * from milk.job_tests")).rows]), /hidden_label|CONFIDENTIAL_EXAMPLE|"12\.05"/);
  assert.ok(!JSON.stringify(runs).includes(key));
  reply = new ServiceError(413, "API_TOO_LARGE");
  assert.equal((await run("snapshot")).error, "JOB_SENT", "POST may have external effects");
  const source = await run("bills");
  assert.equal(source.error, "JOB_TOO_LARGE");
  assert.equal(source.size, undefined);
  assert.equal((await request(path + "/data/history?limit=100")).rows.length, 1);
});
