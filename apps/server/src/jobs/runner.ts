import type { Pool, PoolClient } from "pg";
import { JobRunSchema, JobSchema, type Job, type JobRun } from "../../../../packages/core/src/index.js";
import { schedule } from "../../../../packages/core/src/schedules.js";
import { MetadataStore } from "../base/index.js";
import { reapPreviews } from "../data/drop.js";
import { ServiceError, type ServiceContext } from "../services/common.js";
import { collect, failure, reserve, type Claim, type Reading } from "./claims.js";
import { execute } from "./execute.js";

export type Task = { app_id: string; version: number; name: string; definition: Job; next_run: Date | null };
const iso = (value: Date) => value.toISOString();
const fields = `id, name, version, trigger, scheduled_at as "scheduledAt", started_at as "startedAt",
  duration_ms as "durationMs", affected as rows, error`;
type Row = Omit<JobRun, "scheduledAt" | "startedAt"> & { scheduledAt: Date; startedAt: Date };
function entry(row: Row) {
  return JobRunSchema.parse({ ...row, scheduledAt: iso(row.scheduledAt), startedAt: iso(row.startedAt) });
}
export async function history(client: PoolClient, appId: string) {
  const { rows } = await client.query<Row>("select " + fields +
    " from milk.job_runs where app_id=$1 order by started_at desc, id desc limit 40", [appId]);
  return rows.map(entry);
}

export function begin(client: PoolClient, task: Task, trigger: JobRun["trigger"], now: Date) {
  return task.definition.action.type === "stripe_balance" ?
    reserve(client, task, trigger, now) : run(client, task, trigger, now);
}

export async function finish(ctx: ServiceContext, pending: Claim | JobRun) {
  if (!("token" in pending)) return pending;
  return collect(ctx, pending, (client, reading) =>
    run(client, pending.task, pending.trigger, pending.now, reading, pending.started));
}

async function run(client: PoolClient, task: Task, trigger: JobRun["trigger"], now: Date,
  reading?: Reading, started = performance.now()) {
  const { app_id: appId, version, name } = task;
  const job = JobSchema.parse(task.definition);
  let date = now;
  if (trigger === "schedule") {
    const clock = schedule(job);
    // After downtime, take one current snapshot instead of writing invented
    // historical states for each missed tick.
    date = task.next_run!;
    if (now.getTime() - date.getTime() >= 60_000) {
      date = clock.previousRuns(1, new Date(now.getTime() + 1000))[0] ?? date;
    }
    const next = clock.nextRun(now);
    await client.query("update milk.jobs set next_run=$3, enabled=($3::timestamptz is not null) where app_id=$1 and name=$2",
      [appId, name, next]);
  }
  let affected = 0;
  let error: string | null = reading && "error" in reading ? reading.error : null;
  await client.query("savepoint job_action");
  try {
    await client.query("set local statement_timeout='5s'; set local lock_timeout='1500ms'");
    const sample = reading && "value" in reading ? reading.value : undefined;
    if (sample) await sample.recheck(client);
    if (!error) affected = await execute(client, appId, name, job, date, sample?.amount);
    await client.query("release savepoint job_action");
  } catch (reason) {
    await client.query("rollback to savepoint job_action");
    const code = reason instanceof Error && "code" in reason ? reason.code : undefined;
    error = reason instanceof ServiceError ? failure(reason)
      : reason instanceof RangeError && reason.message === "TOO_MANY_ROWS" ? "TOO_MANY_ROWS"
      : code === "57014" || code === "55P03" ? "JOB_TIMEOUT" : "JOB_FAILED";
  }
  if (error === "JOB_ACCESS" && job.action.type === "app_snapshot") {
    await client.query("update milk.jobs set enabled=false,next_run=null where app_id=$1 and name=$2", [appId, name]);
  }
  const { rows } = await client.query<Row>(`insert into milk.job_runs
      (app_id,name,version,trigger,scheduled_at,started_at,duration_ms,affected,error)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9) returning ${fields}`,
  [appId, name, version, trigger, date, now, Math.round(performance.now() - started), affected, error]);
  await client.query(`delete from milk.job_runs where id in (select id from milk.job_runs
    where app_id=$1 order by started_at desc,id desc offset 200)`, [appId]);
  return entry(rows[0]);
}

// Database-only jobs need one transaction. External snapshots reserve the
// occurrence, release all database locks for the GET, then recheck and commit.
// A provider context selects the independent external queue. A slow provider
// must never delay local updates or the preview reaper.
export async function runDue(pool: Pool, ctx?: ServiceContext, simulation = false): Promise<JobRun | undefined> {
  if (ctx?.simulation) return;
  const pending = await new MetadataStore(pool).transaction<JobRun | Claim | undefined>(async client => {
    const { rows: [task] } = await client.query<Task & { now: Date }>(`
      select j.app_id,j.name,j.definition,j.next_run,a.version,now() as now
      from milk.jobs j join milk.apps a on a.id=j.app_id
      join milk.workspace_members w on w.organization_id=a.organization_id and w.user_id=a.owner_id
      where j.enabled and j.next_run<=now() and not w.disabled and a.version>0
        and (j.claim_until is null or j.claim_until<=now())
        and (j.definition#>>'{action,type}'='stripe_balance')=$1::boolean
        and (not $2::boolean or j.definition#>>'{action,type}'<>'app_snapshot')
      order by j.next_run,j.app_id,j.name limit 1
      for no key update of a skip locked for update of j skip locked for share of w skip locked`, [!!ctx, simulation]);
    if (task) return await begin(client, task, "schedule", task.now);
  });
  return pending && "token" in pending ? finish(ctx!, pending) : pending;
}

export function startJobs(ctx: ServiceContext) {
  const local = startWorker(ctx.pool, undefined, ctx.simulation);
  const external = ctx.simulation ? null : startWorker(ctx.pool, ctx);
  return async () => { await Promise.all([local(), external?.()]); };
}

function startWorker(pool: Pool, ctx?: ServiceContext, simulation = false) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let active: Promise<void>;
  async function tick() {
    let delay = 10000;
    try {
      for (let i = 0; i < 12 && !stopped; i++) {
        if (!await runDue(pool, ctx, simulation)) break;
        if (i === 11) delay = 100;
      }
    } catch {
      console.error("Milk could not process scheduled jobs. Retrying.");
    }
    if (!ctx && !stopped && delay !== 100) {
      try { await reapPreviews(pool); }
      catch { console.error("Milk could not remove a retired preview. Retrying."); }
    }
    if (!stopped) timer = setTimeout(() => { active = tick(); }, delay);
  }
  active = tick();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await active;
  };
}
