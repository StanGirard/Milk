import assert from "node:assert/strict";
import { test } from "node:test";
import { runDue } from "../../apps/server/src/jobs/runner.js";
import { JobHealthSchema, type JobStatus } from "../../packages/core/src/index.js";
import { scheduleStatus } from "../../packages/core/src/job-health.js";
import { fixture, project } from "./fixture.js";

const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64");
const definition = (cron: string) => ({
  cron, timezone: "Europe/Paris",
  action: { type: "insert" as const, table: "notes", values: { body: "synthetic-data-only" } },
});
const nextHour = new Date(Date.now() + 1_800_000).getUTCMinutes() + " * * * *";
const path = "apps/calendar/jobs";

function bundle(cron = nextHour) {
  const input = project("calendar");
  const jobs = { first: definition(cron), second: definition(nextHour), weekly: definition("1 8 * * 1") };
  const manifest = { ...input.manifest, services: { ...input.manifest.services, jobs } };
  return { ...input, manifest, source: { ...input.source, "milk.yaml": encode(manifest),
    "schema.yaml": encode({ tables: { notes: { visibility: "report", columns: { body: "text" } } } }) } };
}

test("the expected slot is evaluated in the schedule timezone, including DST and running posts", () => {
  const job: JobStatus = { name: "morning", enabled: true, definition: definition("0 8 * * *"),
    nextRun: "2026-03-30T06:00:00Z" };
  const now = Date.parse("2026-03-29T10:00:00Z");
  const receipt = { rows: 1, error: null, scheduledAt: "2026-03-29T06:00:00Z" };
  assert.equal(scheduleStatus(job, receipt, now), "passed");
  assert.equal(scheduleStatus(job, { ...receipt, scheduledAt: "2026-03-28T07:00:00Z" }, now), "stale");
  assert.equal(scheduleStatus(job, { ...receipt, rows: 0 }, now), "empty");
  assert.equal(scheduleStatus(job, { ...receipt, error: "JOB_ACCESS" }, now), "denied");
  assert.equal(scheduleStatus(job, { ...receipt, running: true, error: "JOB_OUTCOME_UNKNOWN" }, now), "pending");
  assert.equal(scheduleStatus(job, { ...receipt, error: "JOB_OUTCOME_UNKNOWN" }, now), "unknown");
  assert.equal(scheduleStatus(job, receipt, Date.parse(job.nextRun!) + 59_999), "pending");
  assert.equal(scheduleStatus(job, receipt, Date.parse(job.nextRun!) + 60_000), "stale");
});

test("durable receipts survive a busy sibling and exclude old releases, manual writes and paused sources", async t => {
  const { owner, invite, pool, app } = await fixture(t);
  const request = owner.request;
  const initial = await request("deploy", "POST", bundle(), 200, { "X-Milk-Schedules": "auto" });
  const headers = { "X-Milk-Job-Health": "1" };
  const read = async () => JobHealthSchema.parse((await request(path, "GET", undefined, 200, headers)).health);
  const statuses = async () => (await read()).sources.map(s => [s.name, s.status, s.expected]);
  assert.equal((await request(path)).health, undefined);
  assert.equal((await read()).revisionId, initial.revisionId);
  await request(path + "/second", "PATCH", { enabled: false, version: 1 });
  await request(path + "/second/run", "POST", { version: 1 });
  await pool.query("update milk.jobs set next_run=now()-interval '10 days' where enabled");
  assert.equal((await runDue(pool))?.rows, 1);
  assert.equal((await runDue(pool))?.rows, 1);
  assert.deepEqual(await statuses(), [["first", "passed", true], ["second", "paused", true], ["weekly", "passed", true]]);
  const weekly = (await read()).sources[2];
  assert.equal(weekly.lastScheduled?.rows, 1);
  assert.ok(Number.isInteger(weekly.lastScheduled?.durationMs));
  assert.ok(weekly.lastSuccessAt);
  await pool.query(`insert into milk.job_runs(app_id,name,version,trigger,scheduled_at,started_at,duration_ms,affected,error)
    select j.app_id,'first',1,'manual',now(),now()+n*interval '1 millisecond',1,1,null
    from milk.jobs j cross join generate_series(1,210) n where j.name='first'`);
  await request(path + "/first/run", "POST", { version: 1 });
  assert.equal((await pool.query("select from milk.job_runs")).rowCount, 200);
  assert.ok((await request(path)).runs.every((run: { trigger: string }) => run.trigger === "manual"));
  assert.deepEqual((await read()).sources[2], weekly);
  assert.doesNotMatch(JSON.stringify(await read()), /synthetic-data-only/);

  const editor = await invite("editor");
  const member = "apps/calendar/members/" + editor.id;
  await request(member, "PUT", { role: "viewer" });
  await editor.request(path, "GET", undefined, 403, headers);
  await request(member, "PUT", { role: "editor" });
  await editor.request(path, "GET", undefined, 200, headers);
  const monitor = path + "/first/monitor";
  const omit = { version: 1, expected: false };
  await editor.request(monitor, "PUT", omit, 403);
  await request(monitor, "PUT", { ...omit, version: 2 }, 409);
  await request(monitor, "PUT", { ...omit, expected: "false" }, 400);
  const { token } = await request("tokens", "POST", { name: "Owner policy" });
  const apply = (intent: string) => app.request("https://milk.example/api/" + monitor, {
    method: "PUT", headers: { authorization: "Bearer " + token, "content-type": "application/json",
      "X-Milk-Job-Intent": intent }, body: JSON.stringify(omit),
  });
  const clocks = (await request(path)).jobs;
  for (const intent of ["", "track", "enable", "test"]) assert.equal((await apply(intent)).status, 403);
  assert.equal((await apply("untrack")).status, 200);
  const changes = await pool.query("select details from milk.audit where action='job.monitor'");
  assert.deepEqual(changes.rows, [{ details: { job: "first", version: 1, expected: false, via: "cli", intent: "untrack" } }]);
  assert.deepEqual((await request(path)).jobs, clocks);
  assert.deepEqual((await statuses())[0], ["first", "passed", false]);
  await request("deploy", "POST", { ...bundle(), version: 1, mode: "publish",
    assets: { ...bundle().assets, "index.html": encode({ changed: true }) } }, 200, { "X-Milk-Schedules": "auto" });
  assert.deepEqual(await statuses(), [["first", "pending", false], ["second", "paused", true], ["weekly", "pending", true]]);
  await request("deploy", "POST", { ...bundle("*/30 * * * *"), version: 2, mode: "publish" }, 200, { "X-Milk-Schedules": "auto" });
  assert.deepEqual((await statuses())[0], ["first", "pending", true]);
});
