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

async function client(t: TestContext, fetch: (req: Request) => Response | Promise<Response>) {
  const calls: string[] = [];
  const server = serve({ fetch: req => {
    const call = req.method + " " + new URL(req.url).pathname;
    calls.push(call);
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
  async function run(token: string, error?: string, args = ["sales", "--verify"], json = true) {
    calls.length = 0;
    const result = await exec(process.execPath, [cli, "jobs", ...args, ...(json ? ["--json"] : [])], {
      cwd, env: { PATH: process.env.PATH, HOME: cwd, MILK_ORIGIN: origin, MILK_TOKEN: token },
    }).then(reply => ({ ...reply, code: 0 }), (err: { code: number; stdout: string; stderr: string }) => err);
    for (const secret of [privateValue, token]) {
      assert.ok(!result.stdout.includes(secret) && !result.stderr.includes(secret), "unexpected sensitive output");
    }
    assert.equal(result.code, error ? 1 : 0, result.stdout);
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
  const before = await owner.request("apps/sales/jobs");
  const result = await run(token, undefined, ["sales", "--verify", "--if-version", "1"], false);
  assert.deepEqual(calls, ["GET /api/apps/sales", "GET /api/apps/sales/jobs", "POST /api/apps/sales/runtime", "GET /api/apps/sales"]);
  assert.equal(result.verified, true);
  assert.equal(result.jobs[0].lastScheduled.rows, 1);
  assert.equal(result.jobs[0].tableRows, 2);
  assert.deepEqual([result.summary.active, result.summary.passed, result.summary.paused], [1, 1, 1]);
  assert.deepEqual(await owner.request("apps/sales/jobs"), before);
  await toggle("active", false);
  assert.equal((await run(token, "NO_ACTIVE_JOBS")).verified, false);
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
    assert.deepEqual(calls, []);
  }
  await run(token, "DRAFT_ONLY", [origin + "/apps/sales/preview/test", "--verify"]);
  assert.deepEqual(calls, []);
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
