import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import { build } from "esbuild";
import { runDue } from "../../apps/server/src/jobs/runner.js";
import type { JobRun, JobStatus } from "../../packages/core/src/index.js";
import { kitDefine } from "../../scripts/kit.mjs";
import { fixture, project, random } from "../tenant-runtime/fixture.js";

const exec = promisify(execFile);
const privateValue = "synthetic-private-report-value";
const minute = 60_000;
const next = (Math.floor(Date.now() / minute) + 15) * minute;
const slot = (hours: number) => new Date(next - hours * 60 * minute).toISOString();
const definition = (table: string) => ({
  cron: new Date(next).getUTCMinutes() + " * * * *", timezone: "Europe/Paris",
  action: { type: "insert" as const, table, values: { body: privateValue } },
});

async function client(t: TestContext, fetch: (req: Request) => Response | Promise<Response>, testJobs = false) {
  const calls: string[] = [];
  const server = serve({ fetch: async req => {
    const call = req.method + " " + new URL(req.url).pathname;
    calls.push(call);
    if (call === "POST /api/links/resolve") {
      const { host } = await req.json();
      return host === "reports.example.org" ? Response.json({ slug: "sales" }) :
        Response.json({ error: { code: "NOT_FOUND", message: "no app" } }, { status: 404 });
    }
    if (testJobs && call === "PUT /api/apps/sales/jobs/send_report/monitor") return fetch(req);
    if (testJobs && /^(GET|POST) \/api\/apps\/sales\/(config|review\/[\w-]+|job-tests\/[\w-]+(?:\/[\w-]+)?)$/.test(call)) return fetch(req);
    if (!["GET /api/apps/sales", "GET /api/apps/sales/jobs", "POST /api/apps/sales/runtime"].includes(call)) {
      return new Response(null, { status: 405 });
    }
    return fetch(req);
  }, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const cwd = mkdtempSync(resolve("node_modules/.milk-verify-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const cli = join(cwd, "cli.mjs");
  await build({ entryPoints: ["packages/cli/src/index.ts"], outfile: cli, define: kitDefine(),
    bundle: true, packages: "external", platform: "node", target: "node22", format: "esm" });
  async function run(token: string, error?: string, args = ["sales", "--verify"], json = true, incomplete = false, verb = "jobs") {
    calls.length = 0;
    const result = await exec(process.execPath, [cli, verb, ...args, ...(json ? ["--json"] : [])], {
      cwd, env: { PATH: process.env.PATH, HOME: cwd, MILK_ORIGIN: origin, MILK_TOKEN: token },
    }).then(reply => ({ ...reply, code: 0 }), (err: { code: number; stdout: string; stderr: string }) => err);
    for (const secret of [privateValue, token]) {
      assert.ok(!result.stdout.includes(secret) && !result.stderr.includes(secret), "unexpected sensitive output");
    }
    assert.equal(result.code, error || incomplete ? 1 : 0, result.stdout);
    assert.equal(result.stderr, "");
    if (json) assert.equal(result.stdout.trim().split("\n").length, 1);
    const output = JSON.parse(result.stdout);
    assert.equal(output.error?.code, error, result.stdout);
    return output;
  }
  return { calls, origin, run };
}

test("milk jobs --verify counts a real report once and never triggers a run", async t => {
  const { app, owner, pool, invite } = await fixture(t);
  const input = project("sales");
  const manifest = { ...input.manifest, services: { ...input.manifest.services, jobs: {
    active: definition("notes"), paused: definition("notes"),
  } } };
  const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64");
  const { revisionId } = await owner.request("deploy", "POST", { ...input, manifest, source: {
    ...input.source, "milk.yaml": encode(manifest),
    "schema.yaml": encode({ tables: { notes: { visibility: "report", columns: { body: "text" } } } }),
  } });
  const editor = await invite("editor");
  await owner.request("apps/sales/members/" + editor.id, "PUT", { role: "editor" });
  const { token } = await editor.request("tokens", "POST", { name: "Verification" });
  const toggle = (name: string, enabled: boolean) =>
    owner.request("apps/sales/jobs/" + name, "PATCH", { enabled, version: 1 });
  await toggle("active", true);
  await toggle("paused", false);
  await owner.request("apps/sales/jobs/active/run", "POST", { version: 1 });
  const counts: object[] = [];
  const { calls, run } = await client(t, async req => {
    if (req.method === "POST") {
      const body = await req.clone().json();
      counts.push({ version: req.headers.get("X-Milk-Version"), env: req.headers.get("X-Milk-Environment"), body });
      if (body.request?.op !== "db.query" || body.request?.args?.action !== "aggregate") return new Response(null, { status: 405 });
    }
    return app.fetch(req);
  });
  const pending = await run(token, "JOBS_UNVERIFIED");
  assert.equal(pending.jobs[0].status, "pending");
  assert.equal(pending.jobs[0].lastScheduled, null);
  assert.equal(pending.jobs[0].tableRows, 1);
  assert.deepEqual(counts, [{ version: "1", env: "production", body: { revisionId, request: {
    id: "count-notes", op: "db.query", args: { table: "notes", action: "aggregate", metrics: { total: "count" } },
  } } }]);
  await pool.query("update milk.jobs set next_run=now()-interval '2 days' where name='active'");
  assert.equal((await runDue(pool))?.rows, 1);
  const incomplete = await run(token, "JOBS_UNVERIFIED");
  assert.deepEqual(incomplete.coverage, { expected: 2, passed: 1, missing: [] });
  assert.equal(incomplete.jobs[1].expected, true);
  assert.equal(incomplete.jobs[1].status, "paused");
  assert.equal(incomplete.jobs[1].lastScheduled, null);
  // Tracking is a separate policy. Opting out does not resume a paused job.
  await owner.request("apps/sales/jobs/paused/monitor", "PUT", { version: 1, expected: false });
  const before = await owner.request("apps/sales/jobs");
  assert.equal(before.health, undefined);
  const result = await run(token, undefined, ["sales", "--verify", "--if-version", "1"], false);
  assert.deepEqual(calls, ["GET /api/apps/sales", "GET /api/apps/sales/jobs", "POST /api/apps/sales/runtime", "GET /api/apps/sales"]);
  assert.equal(result.verified, true);
  assert.deepEqual(result.coverage, { expected: 1, passed: 1, missing: [] });
  assert.equal(result.jobs[0].lastScheduled.rows, 1);
  assert.equal(result.jobs[0].tableRows, 2);
  assert.deepEqual([result.summary.active, result.summary.passed, result.summary.paused], [1, 1, 1]);
  const byHost = await run(token, undefined, ["https://REPORTS.example.org/", "--verify", "--if-version", "1"]);
  assert.equal(byHost.verified, true);
  assert.equal(byHost.revisionId, revisionId);
  assert.deepEqual(calls, ["POST /api/links/resolve", "GET /api/apps/sales", "GET /api/apps/sales/jobs",
    "POST /api/apps/sales/runtime", "GET /api/apps/sales"]);
  assert.deepEqual(await owner.request("apps/sales/jobs"), before);
  const required = await run(token, "JOBS_UNVERIFIED", ["sales", "--verify", "--expect", "paused,removed", "active"]);
  assert.deepEqual(required.coverage, { expected: 3, passed: 1, missing: ["removed"] });
  assert.equal(required.jobs[1].expected, true);
  await toggle("active", false);
  assert.equal((await run(token, "NO_ACTIVE_JOBS")).verified, false);
  await toggle("active", true);
  const resumed = await run(token, "JOBS_UNVERIFIED");
  assert.equal(resumed.jobs[0].status, "pending");
  assert.equal(resumed.jobs[0].lastScheduled, null);
  assert.equal(resumed.jobs[0].lastSuccessAt, result.jobs[0].lastScheduled.startedAt);
  await owner.request("apps/sales/members/" + editor.id, "PUT", { role: "viewer" });
  await run(token, "FORBIDDEN");
  assert.deepEqual(calls, ["GET /api/apps/sales"]);
});

test("verify separates scheduled runs, stale clocks, provider failures and missing counts without printing values", async t => {
  const token = random();
  const names = ["sales", "stale", "failed", "paused", "unscheduled", "outcome", "denied", "empty", "unknown", "missing", "auth", "overdue"];
  const jobs: JobStatus[] = names.map(name => ({
    name, definition: definition(name), enabled: name !== "paused",
    nextRun: ["paused", "unscheduled"].includes(name) ? null : slot(name === "overdue" ? 1 : 0),
  }));
  function record(name: string, hours = 1, overrides?: Partial<JobRun>): JobRun {
    return { id: random(), version: 4, name, trigger: "schedule", scheduledAt: slot(hours), startedAt: slot(hours),
      rows: 1, error: null, durationMs: 48, ...overrides };
  }
  const runs = [
    record("sales", 2, { error: "JOB_SIZE" }), record("sales"), record("sales", 1, { trigger: "manual", error: privateValue }),
    record("stale", 2), record("failed", 1, { error: privateValue }), record("outcome", 1, { error: "JOB_OUTCOME_UNKNOWN" }),
    record("denied"), record("empty"), record("unknown"), record("missing", 1, { version: 3 }),
    record("auth", 1, { error: "JOB_AUTH" }), record("overdue", 2),
  ];
  let change = {};
  let reads = 0;
  let collision = false;
  const { run, calls, origin } = await client(t, async req => {
    if (req.method === "POST") {
      const { request } = await req.json();
      const { id, args: { table } } = request;
      if (collision) return Response.json({ error: { code: "STALE_REVISION", message: privateValue } }, { status: 409 });
      if (table === "denied") return Response.json({ id, ok: false, error: { code: "FORBIDDEN", message: privateValue } });
      if (table === "unknown") return Response.json({ id, ok: true, data: [] });
      if (table === "stale") return Response.json({ id: "unrelated", ok: true, data: [{ total: 0 }] });
      if (table === "missing") return Response.json({ id, ok: true, data: [{ total: "0", body: privateValue }] });
      return Response.json({ id, ok: true, data: [{ total: table === "empty" ? 0 : 7 }] });
    }
    if (req.url.endsWith("/jobs")) return Response.json({ jobs, runs });
    const detail = { slug: "sales", name: privateValue, description: "", role: "owner", version: 4, revisionId: "live",
      ownerName: privateValue, updatedAt: slot(2), favorite: false, database: "ready", tables: names, connections: [], members: [], revisions: [] };
    return Response.json(++reads > 1 ? { ...detail, ...change } : detail);
  });
  const result = await run(token, "JOBS_UNVERIFIED");
  assert.deepEqual(result.jobs.map((item: { status: string }) => item.status), [
    "passed", "stale", "failed", "paused", "unscheduled", "unknown", "denied", "empty", "unknown", "pending", "denied", "stale",
  ]);
  assert.equal(result.jobs[0].lastScheduled.error, null);
  assert.equal(result.jobs[2].lastScheduled.error, "UNKNOWN_ERROR");
  assert.equal(result.jobs[5].lastScheduled.error, "JOB_OUTCOME_UNKNOWN");
  assert.equal(result.jobs[5].lastScheduled.durationMs, 48);
  for (const i of [1, 6, 8, 9]) assert.equal(result.jobs[i].tableRows, null);
  assert.equal(result.jobs[7].tableRows, 0);
  assert.equal(result.jobs[9].lastScheduled, null);
  assert.deepEqual([result.summary.active, result.summary.passed, result.summary.unknown], [10, 1, 2]);
  while (runs.length < 40) runs.push(record("sales", 2, { trigger: "manual" }));
  assert.equal((await run(token, "JOBS_UNVERIFIED")).jobs[9].status, "pending");
  runs[runs.findIndex(run => run.version === 3)] = record("sales", 2, { trigger: "manual" });
  assert.equal((await run(token, "JOBS_UNVERIFIED")).jobs[9].status, "unknown");
  // A filtered update can legitimately affect zero rows. Only the two
  // scheduled jobs participate in the verdict, even if a paused job failed.
  jobs.splice(0, jobs.length, jobs[0], jobs[2], jobs[4], {
    ...jobs[7], definition: { ...definition("empty"), action: {
      type: "update", table: "empty", where: { body: privateValue }, values: { body: "changed" },
    } },
  });
  jobs[1].enabled = false;
  jobs[1].nextRun = null;
  runs.find(run => run.name === "empty")!.rows = 0;
  const mixed = await run(token);
  assert.deepEqual([mixed.verified, mixed.summary.active, mixed.summary.passed], [true, 2, 2]);
  assert.deepEqual([mixed.summary.paused, mixed.summary.unscheduled], [1, 1]);
  for (const args of [["--verify"], ["sales", "--verify", "--confirm-post"], ["sales", "--verify", "--test", "sales"],
    ["sales", "--verify", "--enable", "sales"], ["sales", "--verify", "--if-version", "0"]]) {
    await run(token, "USAGE", args);
    assert.equal(calls.length, 0);
  }
  await run(token, "DRAFT_ONLY", [origin + "/apps/sales/preview/test", "--verify"]);
  assert.equal(calls.length, 0);
  await run(token, "VERSION_CONFLICT", ["sales", "--verify", "--if-version", "3"]);
  assert.deepEqual(calls, ["GET /api/apps/sales"]);
  for (const final of [{ version: 5 }, { revisionId: "replacement" }, { role: "editor" }, { role: "viewer" }]) {
    reads = 0;
    change = final;
    const error = await run(token, "role" in final ? "FORBIDDEN" : "VERSION_CONFLICT");
    assert.equal(error.jobs, undefined);
  }
  reads = 0;
  change = {};
  collision = true;
  await run(token, "VERSION_CONFLICT");
  collision = false;
  runs.unshift(record("sales", 1, { version: 5 }));
  await run(token, "VERSION_CONFLICT");
  assert.deepEqual(calls, ["GET /api/apps/sales", "GET /api/apps/sales/jobs"]);
});

test("owner CLI --test-all checks a draft once, skips POST, keeps samples private and leaves clocks and rows untouched", async t => {
  let reads = 0;
  let malformed = false;
  const { app, owner: { request }, invite } = await fixture(t, { async externalApi() {
    reads++;
    return malformed ? { items: [] } : { items: [{ amount: 42137 }] };
  } });
  const definition = { kind: "http", origin: "https://metrics.example", auth: "bearer", actions: [
    { name: "bills", title: "Bills", method: "GET", path: "/bills", fields: [], execution: "scheduled" },
    { name: "issues", title: "Issues", method: "POST", path: "/issues", fields: ["query"], execution: "scheduled" },
  ] };
  await request("integrations", "POST", { definition, label: "Reports", key: random() });
  const input = project("sales");
  const hourly = (action: object) => ({ cron: "0 * * * *", timezone: "Europe/Paris", action });
  const manifest = { ...input.manifest, services: { ...input.manifest.services, api: ["bills", "issues"], jobs: {
    read_invoices: hourly({ type: "api_snapshot", table: "history", api: "bills", method: "GET", fields: { total: "items.0.amount" } }),
    local_sum: hourly({ type: "script", table: "history", code: "return {total: 3124}" }),
    send_report: hourly({ type: "script", table: "history", code: "return {total: 1}", source: {
      type: "api", api: "issues", method: "POST", input: { query: "sample" },
    } }),
  } } };
  const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64");
  const deployment = { ...input, manifest, source: { ...input.source, "milk.yaml": encode(manifest),
    "schema.yaml": encode({ tables: { history: { visibility: "report", columns: { total: "number" } } } }) } };
  const live = await request("deploy", "POST", { ...deployment, mode: "draft" });
  const { management } = await request("integrations");
  const [{ id, revision }] = management.integrations;
  await request("integrations/" + id + "/apps/sales", "PUT",
    { revision, appId: management.apps[0].id, allow: ["bills", "issues"] });
  await request("revisions/" + live.revisionId + "/promote", "POST", { version: 0 });
  const { revisionId } = await request("deploy", "POST", { ...deployment, version: 1, mode: "draft" });
  const { token } = await request("tokens", "POST", { name: "Agent" });
  const editor = await invite("editor");
  await request("apps/sales/members/" + editor.id, "PUT", { role: "editor" });
  const other = await editor.request("tokens", "POST", { name: "Other" });
  const { origin, run, calls } = await client(t, async req => {
    const response = await app.fetch(req);
    // The test installation lives behind a random local port. Keep the
    // server-generated review path and advertise that public origin.
    const url = new URL(req.url);
    if (!response.ok || !url.pathname.includes("/review/")) return response;
    const review = await response.json();
    assert.equal(new URL(review.studioUrl).origin, "https://milk.example");
    return Response.json({ ...review, studioUrl: url.origin + review.studioUrl.slice("https://milk.example".length) });
  }, true);
  const draft = origin + "/apps/sales/preview/" + revisionId;
  const status = await run(token, undefined, ["sales"], true, false, "status");
  assert.equal(status.jobHealth.revisionId, live.revisionId);
  assert.equal(status.jobHealth.sources.find((source: { name: string }) => source.name === "send_report").status, "paused");
  assert.ok(calls.every(call => call.startsWith("GET ")));
  const alias = "https://reports.example.org";
  const inspect = (address: string, error?: string) => run(token, error, [address], true, false, "status");
  const byHost = await inspect(alias);
  assert.equal(byHost.alias, alias);
  assert.equal(byHost.stableUrl, origin + "/apps/sales");
  assert.equal(byHost.checkoutCommand, status.checkoutCommand);
  assert.equal(byHost.jobHealth.version, 1);
  assert.equal(calls[0], "POST /api/links/resolve");
  assert.ok(calls.slice(1).every(call => call.startsWith("GET ")));
  assert.equal((await run(token, undefined, [alias])).revisionId, live.revisionId);
  assert.equal((await inspect(origin + "/apps/sales?v=1")).revisionId, live.revisionId);
  assert.equal((await inspect(origin + "/studio/sales?job=send_report#taches")).revisionId, live.revisionId);
  assert.equal((await inspect(origin + "/studio/sales?revision=" + revisionId + "#taches")).revisionId, revisionId);
  await inspect("https://missing.example.org", "NOT_FOUND");
  assert.deepEqual(calls, ["POST /api/links/resolve"]);
  for (const address of [alias + "/?token=synthetic", alias + "/other", "https://user@reports.example.org"]) {
    await inspect(address, "INVALID_URL");
    assert.deepEqual(calls, []);
  }
  for (const flags of [["--test-all"], ["--enable", "send_report"], ["--untrack", "send_report"]]) {
    await run(token, "INVALID_URL", [alias, ...flags]);
    assert.deepEqual(calls, []);
  }
  assert.equal((await run(token, undefined, [draft], true, false, "status")).jobHealth, undefined);
  assert.ok(!calls.includes("GET /api/apps/sales/jobs"));
  const args = [draft, "--test-all", "--if-version", "1"];
  await run(token, "USAGE", [...args, "--confirm-post"]);
  assert.equal(calls.length, 0);
  await run(token, "USAGE", [...args, "--test", "local_sum"]);
  assert.equal(calls.length, 0);
  await run(token, "VERSION_CONFLICT", [draft, "--test-all", "--if-version", "0"]);
  await run(other.token, "OWNER_REQUIRED", args);
  assert.equal(reads, 0);
  const clocks = await request("apps/sales/jobs");
  await run(token, "DRAFT_ONLY", [draft, "--track", "send_report"]);
  await run(token, "USAGE", ["sales", "--untrack", "send_report", "--confirm-post"]);
  await run(token, "USAGE", ["sales", "--disable", "send_report", "--expect", "send_report"]);
  await run(token, "VERSION_CONFLICT", ["sales", "--untrack", "send_report", "--if-version", "2"]);
  await run(other.token, "FORBIDDEN", ["sales", "--untrack", "send_report"]);
  for (const [option, expected] of [["--untrack", false], ["--track", true]] as const) {
    const updated = await run(token, undefined, ["sales", option, "send_report", "--if-version", "1"]);
    assert.equal(updated.health.sources.find((source: { name: string }) => source.name === "send_report").expected, expected);
    assert.deepEqual(calls.filter(s => !s.startsWith("GET")), ["PUT /api/apps/sales/jobs/send_report/monitor"]);
    assert.deepEqual(await request("apps/sales/jobs"), clocks);
    assert.equal(reads, 0);
  }
  const report = await run(token, undefined, args);
  assert.equal(report.revisionId, revisionId);
  assert.equal(report.draft, true);
  assert.deepEqual(report.summary, { passed: 2, skipped: 1, failed: 0, unknown: 0, unavailable: 0 });
  assert.equal(report.persisted, false);
  // A random UUID, port or duration can contain the digits of a sample.
  // Check the actual output contract, including nested result fields.
  assert.deepEqual(Object.keys(report).sort(),
    ["draft", "origin", "persisted", "revisionId", "slug", "studio", "summary", "tests", "version"]);
  assert.equal(report.origin, origin);
  assert.equal(report.studio, origin + "/studio/sales?revision=" + revisionId + "#taches");
  assert.equal(report.slug, "sales");
  assert.equal(report.version, 1);
  assert.equal(report.tests.length, 3);
  for (const name of ["local_sum", "read_invoices"]) {
    const item = report.tests.find((item: { name: string }) => item.name === name);
    assert.ok(Number.isInteger(item?.durationMs) && item.durationMs >= 0);
    assert.deepEqual(item, { name, status: "passed", durationMs: item.durationMs,
      result: { ok: true, rows: 1, columns: ["total"] } });
  }
  assert.deepEqual(report.tests.find((item: { name: string }) => item.name === "send_report"),
    { name: "send_report", status: "skipped", reason: "confirm_post" });
  assert.equal(reads, 1);
  assert.ok(calls.filter(s => s.startsWith("POST")).every(s => s.includes("/job-tests/" + revisionId + "/")));
  assert.equal(calls.filter(s => s.startsWith("POST")).length, 2);
  malformed = true;
  const next = await run(token, undefined, ["sales", "--test-all"], true, true);
  assert.equal(next.revisionId, live.revisionId);
  assert.equal(next.draft, false);
  assert.equal(reads, 2);
  assert.equal(next.summary.failed, 1);
  assert.equal(next.tests.find((item: { name: string }) => item.name === "read_invoices").result.error, "JOB_FIELDS");
  assert.deepEqual(await request("apps/sales/jobs"), clocks);
  const rows = await request("apps/sales/runtime", "POST", { revisionId: live.revisionId,
    request: { id: "history", op: "db.query", args: { table: "history", action: "select", columns: "*" } } });
  assert.deepEqual(rows.data, []);
});
