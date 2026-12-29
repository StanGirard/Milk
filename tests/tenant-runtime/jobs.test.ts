import assert from "node:assert/strict";
import { test } from "node:test";
import { reapPreviews } from "../../apps/server/src/data/drop.js";
import { runDue } from "../../apps/server/src/jobs/runner.js";
import { schedule } from "../../packages/core/src/schedules.js";
import { project, fixture } from "./fixture.js";

const encode = (input: unknown) => Buffer.from(JSON.stringify(input)).toString("base64");
const sales = { table: "orders", action: "insert", values: [
  { amount: 12, paid: true }, { amount: 4, paid: false }, { amount: 11, paid: true },
] };
const schema = { tables: {
  orders: { visibility: "team", columns: { amount: "number", paid: "boolean", day: "text" } },
  stats: { visibility: "team", columns: { orders: "number", total: "number", date: "text" } },
  secret: { visibility: "personal", columns: { total: "number" } },
} };
function bundle(cron = "0 8 * * *", from = "orders") {
  const input = project("sales");
  const jobs = {
    totals: { cron, timezone: "Europe/Paris", action: { type: "insert", table: "stats", values: {
      date: { clock: "today" }, orders: { aggregate: "count", from },
      total: { aggregate: "sum", column: "amount", from, where: { paid: true } },
    } } },
    update: { cron: "*/15 * * * *", action: { type: "update", table: "orders", where: { paid: true },
      values: { day: { clock: "now" } } } },
  };
  const manifest = { ...input.manifest, services: { ...input.manifest.services, jobs } };
  return { ...input, manifest, source: { ...input.source, "milk.yaml": encode(manifest), "schema.yaml": encode(schema) } };
}

test("five-field cron follows local mornings across the daylight saving change", () => {
  const next = schedule({ cron: "0 8 * * *", timezone: "Europe/Paris" });
  assert.equal(next.nextRun(new Date("2026-03-27T12:00Z"))!.toISOString(), "2026-03-28T07:00:00.000Z");
  assert.equal(next.nextRun(new Date("2026-03-28T12:00Z"))!.toISOString(), "2026-03-29T06:00:00.000Z");
  assert.throws(() => schedule({ cron: "22 * * * * *" }));
  assert.throws(() => schedule({ cron: "30 7 * * *", timezone: "Unknown/Zone" }));
});

test("jobs stay paused until approved, snapshot an active schema once and preserve state only across compatible releases", async t => {
  const { owner, invite, pool } = await fixture(t);
  const admin = owner.request;
  const editor = await invite("editor");
  const paths = "apps/sales/jobs";
  const task = paths + "/totals";
  const invalid = await admin("deploy", "POST", bundle("0 33 * * *"), 400);
  assert.match(invalid.error.message, /INVALID_JOB/);
  const personal = await admin("deploy", "POST", bundle("0 8 * * *", "secret"), 400);
  assert.match(personal.error.message, /team/);
  const draft = await admin("deploy", "POST", { ...bundle(), mode: "draft" });
  assert.equal((await admin(paths)).jobs.length, 2);
  assert.equal((await pool.query("select from milk.jobs")).rowCount, 0);
  await admin(task + "/run", "POST", { version: 0 }, 409);
  await admin("revisions/" + draft.revisionId + "/promote", "POST", { version: 0 });
  await admin("apps/sales/members/" + editor.id, "PUT", { role: "editor" });
  const initial = await editor.request(paths);
  assert.equal(initial.jobs[0].enabled, false);
  await editor.request(task, "PATCH", { version: 1, enabled: true }, 403);
  const query = async (args: object) => {
    const response = await admin("apps/sales/runtime", "POST", {
      revisionId: draft.revisionId, request: { id: "data", op: "db.query", args },
    });
    assert.equal(response.ok, true, response.error?.code);
    return response.data;
  };
  await query(sales);
  const manual = await admin(task + "/run", "POST", { version: 1 });
  assert.equal(manual.error, null);
  assert.equal(manual.rows, 1);
  assert.equal(manual.trigger, "manual");
  const [stats] = await query({ action: "select", table: "stats" });
  assert.equal(stats.total, 23);
  assert.equal(stats.orders, 3);
  assert.equal(stats.user_id, "job/totals");
  assert.match(stats.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal((await admin(paths + "/update/run", "POST", { version: 1 })).rows, 2);
  const orders = await query({ action: "select", table: "orders" });
  assert.ok(orders.every((item: { day: string; paid: boolean }) => !!item.day === item.paid));
  await admin(task, "PATCH", { version: 1, enabled: true });
  assert.ok((await admin(paths)).jobs[0].nextRun);
  await pool.query("update milk.jobs set next_run=now()-interval '4 days' where name='totals'");
  const results = await Promise.all([runDue(pool), runDue(pool), runDue(pool)]);
  const runs = results.filter(r => r !== undefined);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].trigger, "schedule");
  assert.equal(runs[0].rows, 1);
  assert.equal(await runDue(pool), undefined);
  assert.equal((await query({ action: "select", table: "stats" })).length, 2);
  const after = await admin(paths);
  assert.equal(after.runs.length, 3);
  await admin("deploy", "POST", { ...bundle(), version: 1, mode: "publish" });
  assert.equal((await admin(paths)).jobs[0].nextRun, after.jobs[0].nextRun);
  await admin(task + "/run", "POST", { version: 1 }, 409);
  const change = await admin("deploy", "POST", { ...bundle("15 7 * * *"), version: 2, mode: "draft" });
  assert.equal((await admin(paths)).jobs[0].enabled, true);
  await admin("revisions/" + change.revisionId + "/promote", "POST", { version: 2 });
  assert.equal((await admin(paths)).jobs[0].enabled, false);
  await admin(task, "PATCH", { version: 3, enabled: true });
  await admin("apps/sales/transfer", "POST", { userId: editor.id });
  assert.equal((await editor.request(paths)).jobs[0].enabled, false);
  await editor.request("apps/sales", "DELETE", { confirm: "sales" });
  assert.equal((await pool.query("select from milk.job_runs")).rowCount, 0);
});

test("publication starts append jobs atomically, respects a pause, keeps unchanged slots and never repeats approval", async t => {
  const { owner: { request }, pool, invite } = await fixture(t);
  const headers = { "X-Milk-Schedules": "auto" };
  const path = "apps/sales/jobs";
  const set = (enabled: boolean, version: number) => request(path + "/totals", "PATCH", { enabled, version });
  await request("deploy", "POST", bundle(), 400, { "X-Milk-Schedules": "unknown" });
  const queued = await request("deploy", "POST", { ...bundle(), mode: "draft" }, 200, headers);
  assert.equal(queued.schedules, undefined);
  assert.equal((await pool.query("select from milk.jobs")).rowCount, 0);
  const approve = "revisions/" + queued.revisionId + "/promote";
  const first = await request(approve, "POST", { version: 0 }, 200, headers);
  const clock = first.schedules.find((job: { name: string }) => job.name === "totals");
  assert.equal(clock.reason, "started");
  assert.ok(clock.enabled && Date.parse(clock.nextRun) > Date.now() - 1000);
  assert.deepEqual(first.schedules.find((job: { name: string }) => job.name === "update"), {
    name: "update", enabled: false, reason: "manual_update", nextRun: null,
  });
  assert.equal((await request(path)).runs.length, 0);
  await set(false, 1);
  const replay = await request(approve, "POST", { version: 0 }, 200, headers);
  assert.equal(replay.schedules[0].reason, "already_published");
  assert.equal(replay.schedules[0].enabled, false);
  const changed = async (version: number, cron: string, policy = "auto") => {
    const published = await request("deploy", "POST", { ...bundle(cron), version, mode: "publish" },
      200, { "X-Milk-Schedules": policy });
    return published.schedules.find((job: { name: string }) => job.name === "totals");
  };
  assert.equal((await changed(1, "15 9 * * *", "confirm-post")).reason, "paused");
  await set(true, 2);
  const restarted = await changed(2, "30 9 * * *");
  assert.equal(restarted.reason, "restarted");
  assert.ok(restarted.enabled);
  const same = await changed(3, "30 9 * * *", "paused");
  assert.equal(same.reason, "unchanged");
  assert.equal(same.nextRun, restarted.nextRun);
  const editor = await invite("read-only-editor");
  await request("apps/sales/members/" + editor.id, "PUT", { role: "editor" });
  await editor.request("deploy", "POST", { ...bundle(), version: 4, mode: "publish" }, 403, headers);
  const manual = await changed(4, "0 9 * * *", "paused");
  assert.equal(manual.reason, "requested_pause");
  assert.equal(manual.enabled, false);
  await set(true, 5);
  const rollback = await request("revisions/" + first.revisionId + "/rollback", "POST", { version: 5 }, 200, headers);
  assert.equal(rollback.schedules[0].enabled, false);
  assert.equal((await request(path)).jobs[0].nextRun, null);
  assert.equal((await request(path)).runs.length, 0);
});

test("an over-large scheduled update rolls back and records a bounded failure", async t => {
  const { owner, pool } = await fixture(t);
  const admin = owner.request;
  await admin("deploy", "POST", bundle());
  const { rows: [db] } = await pool.query("select schema_name from milk.environments where environment='production'");
  const table = db.schema_name + ".orders";
  await pool.query("insert into " + table + " (user_id,paid) select 'demo', true from generate_series(1,1001)");
  const result = await admin("apps/sales/jobs/update/run", "POST", { version: 1 });
  assert.equal(result.error, "TOO_MANY_ROWS");
  assert.equal(result.rows, 0);
  assert.equal((await pool.query("select from " + table + " where day is not null")).rowCount, 0);
  assert.deepEqual((await admin("apps/sales/jobs")).runs, [result]);
});

test("preview cleanup follows publication or explicit discard and retains production, sources and active drafts", async t => {
  const { owner: { request }, pool } = await fixture(t);
  const first = await request("deploy", "POST", { ...bundle(), mode: "draft" });
  const a = await request("deploy", "POST", { ...bundle(), mode: "draft", version: 0 });
  assert.equal(await reapPreviews(pool), false);
  await request("apps/sales/discard/" + a.revisionId, "POST", { version: 0 });
  await Promise.all([reapPreviews(pool), reapPreviews(pool)]);
  const all = async () => (await pool.query("select revision_id,environment from milk.environments order by environment")).rows;
  assert.deepEqual(await all(), [{ revision_id: first.revisionId, environment: "preview" }]);
  await request("revisions/" + first.revisionId + "/promote", "POST", { version: 0 });
  const current = await request("deploy", "POST", { ...bundle(), mode: "draft", version: 1 });
  assert.equal(await reapPreviews(pool), true);
  assert.equal(await reapPreviews(pool), false);
  assert.deepEqual(await all(), [
    { revision_id: current.revisionId, environment: "preview" },
    { revision_id: first.revisionId, environment: "production" },
  ]);
  assert.equal((await pool.query("select from milk.revisions")).rowCount, 3);
});
