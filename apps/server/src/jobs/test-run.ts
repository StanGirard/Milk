import type { PoolClient } from "pg";
import {
  JobResultSchema, TestedJobSchema, type JobResult, type TestedJob, type TestJob,
} from "../../../../packages/core/src/index.js";
import { apiSource, snapshotIssue } from "../../../../packages/core/src/api-snapshot.js";
import { scriptIssue } from "../../../../packages/core/src/script.js";
import { MetadataStore } from "../base/index.js";
import { access, activeMembers, hidden, type Access } from "../publisher/catalog.js";
import { fail } from "../publisher/errors.js";
import type { Scope } from "../runtime/access.js";
import { ServiceError, type ServiceContext } from "../services/common.js";
import { inspectJobs } from "./checks.js";
import { failure } from "./claims.js";
import { jobDatabase } from "./database.js";
import { execute, ProjectionError } from "./execute.js";
import { readJob } from "./read.js";
import { ScriptError } from "./script.js";

function changed(): never {
  fail(409, "JOB_TEST_CHANGED", "Refresh and review the current revision, access and latest test before trying again.");
}

// Reserve durably before any external work. A confirmation is good for one
// attempt, including if the HTTP response is lost. No retry timer exists.
export async function reserveTest(client: PoolClient, app: Access, revisionId: string, name: string,
  input: TestJob, simulation: boolean) {
  if (app.version !== input.version) changed();
  const { manifest, tests, live } = await inspectJobs(client, app, revisionId, simulation, true);
  const item = tests.find(row => row.test.name === name);
  if (!item) hidden();
  if (item.test.unavailable === "busy") fail(409, "JOB_BUSY", "A test or job is already running.");
  if (item.test.stamp !== input.stamp) changed();
  const scope: Scope = { organizationId: app.organization_id, appId: app.id, actorId: app.owner_id,
    revisionId, environment: live ? "production" : "preview" };
  const { job, binding } = item;
  const source = apiSource(job.action);
  if (source?.method === "POST" && !input.confirmPost) fail(400, "JOB_CONFIRM_POST", "Confirm the real POST request.");
  if ((source && snapshotIssue(source)) || (job.action.type === "script" && scriptIssue(job.action.code))) {
    fail(400, "INVALID_JOB", "Check the script or input before testing.");
  }
  await jobDatabase(client, app.id, name, job, scope);
  const { rows: [entry] } = await client.query<{ token: string; date: Date }>(`
    insert into milk.job_tests(app_id,revision_id,name,actor_id,binding) values($1,$2,$3,$4,$5)
    on conflict(app_id,revision_id,name) do update set actor_id=excluded.actor_id, binding=excluded.binding,
      token=excluded.token, started_at=excluded.started_at, result=null,duration_ms=null
    returning token,started_at as date`, [app.id, revisionId, name, app.owner_id, binding]);
  return { scope, slug: app.slug, manifest, job, binding, date: entry.date,
    lease: { name, token: entry.token, version: app.version } };
}

type Pending = Awaited<ReturnType<typeof reserveTest>>;

async function current(client: PoolClient, pending: Pending, ctx: ServiceContext) {
  const { slug, scope, lease, binding } = pending;
  if (!(await activeMembers(client, scope.organizationId!, [scope.actorId])).has(scope.actorId)) changed();
  const app = await access(client, scope.actorId, scope.organizationId!, slug, "noKey");
  if (app.id !== scope.appId || app.version !== lease.version || app.role !== "owner") changed();
  const state = await inspectJobs(client, app, scope.revisionId, !!ctx.simulation, true);
  const item = state.tests.find(row => row.test.name === lease.name);
  if (!item?.record?.running || item.record.token !== lease.token) changed();
  return { app, valid: item.binding === binding };
}

function diagnostic(reason: unknown): JobResult {
  if (reason instanceof ScriptError) return { ok: false, error: "JOB_SCRIPT", fault: reason.fault };
  if (reason instanceof ProjectionError) return JobResultSchema.parse({ ok: false, ...reason.issue });
  const sql = reason instanceof Error && "code" in reason ? reason.code : undefined;
  const error = reason instanceof ServiceError ? failure(reason)
    : reason instanceof RangeError && reason.message === "TOO_MANY_ROWS" ? "TOO_MANY_ROWS"
    : sql === "57014" || sql === "55P03" ? "JOB_TIMEOUT" : "JOB_FAILED";
  return { ok: false, error };
}

export async function finishTest(ctx: ServiceContext, pending: Pending) {
  const start = performance.now();
  const { scope, manifest, job, lease, date } = pending;
  const { name, token } = lease;
  const store = new MetadataStore(ctx.pool);
  const beforeSend = () => store.transaction(async client => {
    if (!(await current(client, pending, ctx)).valid) changed();
  });
  const reading = await readJob(ctx, scope, manifest, name, job, date, beforeSend, lease)
    .then(value => ({ value }), reason => ({ error: diagnostic(reason) }));
  return store.transaction(async client => {
    const { app, valid } = await current(client, pending, ctx);
    let sample: TestedJob["sample"] = [];
    let result: JobResult;
    if (!valid) result = { ok: false, error: "JOB_ACCESS" };
    else if ("error" in reading) result = reading.error;
    else {
      await client.query("savepoint job_test");
      try {
        await client.query("set local statement_timeout='5s'; set local lock_timeout='1500ms'");
        await reading.value?.recheck(client);
        const output = await execute(client, scope.appId, name, job, date, reading.value?.result, scope);
        sample = output.sample;
        result = { ok: true, rows: output.rows, columns: output.columns };
        await client.query("release savepoint job_test");
      } catch (reason) {
        await client.query("rollback to savepoint job_test");
        result = diagnostic(reason);
      }
    }
    const saved = await client.query(`update milk.job_tests set result=$5,duration_ms=$6
      where app_id=$1 and revision_id=$2 and name=$3 and token=$4 and result is null
        and started_at>clock_timestamp()-interval '60 seconds'`,
    [scope.appId, scope.revisionId, name, token, JobResultSchema.parse(result), Math.round(performance.now() - start)]);
    if (!saved.rowCount) changed();
    const { report } = await inspectJobs(client, app, scope.revisionId, !!ctx.simulation, true);
    const test = report.tests.find(row => row.name === name)!;
    return TestedJobSchema.parse({ test, sample: test.status === "passed" ? sample : [] });
  });
}
