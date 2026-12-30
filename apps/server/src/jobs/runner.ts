import type { Pool, PoolClient } from "pg";
import { JobDiagnosticSchema, JobRunSchema, JobSchema, type Job, type JobRun } from "../../../../packages/core/src/index.js";
import { MetadataStore } from "../base/index.js";
import { reapPreviews } from "../data/drop.js";
import type { ServiceContext } from "../services/common.js";
import { advance, collect, occurrence, reserve, type Claim } from "./claims.js";
import { diagnostic } from "./diagnostic.js";
import type { Reading } from "./read.js";
import { execute } from "./execute.js";

export type Task = { app_id: string; version: number; name: string; definition: Job; next_run: Date | null };
const iso = (value: Date) => value.toISOString();
const fields = `id, name, version, trigger, scheduled_at as "scheduledAt", started_at as "startedAt",
  duration_ms as "durationMs", affected as rows, error, diagnostic`;
type Row = Omit<JobRun, "scheduledAt" | "startedAt"> & { scheduledAt: Date; startedAt: Date; diagnostic: unknown };
function entry({ diagnostic, ...row }: Row) {
  const detail = diagnostic ? JobDiagnosticSchema.parse(diagnostic) : undefined;
  return JobRunSchema.parse({ ...row, ...detail, scheduledAt: iso(row.scheduledAt), startedAt: iso(row.startedAt) });
}
export async function history(client: PoolClient, appId: string) {
  // A reserved POST has a durable unknown-outcome receipt until the provider
  // answers. Only its own live claim distinguishes that state from a lost reply.
  const { rows } = await client.query<Row & { pending: boolean }>(`select ${fields},
    exists(select from milk.jobs j where j.app_id=r.app_id and j.name=r.name
      and j.claim=r.id and j.claim_until>clock_timestamp()) as pending
    from milk.job_runs r where app_id=$1 order by started_at desc, id desc limit 40`, [appId]);
  return rows.map(({ pending, ...row }) => entry(pending ? { ...row, running: true } : row));
}

export function begin(client: PoolClient, task: Task, trigger: JobRun["trigger"], now: Date) {
  return ["stripe_balance", "api_snapshot", "script"].includes(task.definition.action.type) ?
    reserve(client, task, trigger, now) : run(client, task, trigger, now);
}

export async function finish(ctx: ServiceContext, pending: Claim | JobRun) {
  if (!("token" in pending)) return pending;
  return collect(ctx, pending, (client, reading) =>
    run(client, pending.task, pending.trigger, pending.now, reading, pending.started, pending.receipt));
}

async function run(client: PoolClient, task: Task, trigger: JobRun["trigger"], now: Date,
  reading?: Reading, started = performance.now(), receipt?: string) {
  const { app_id: appId, version, name } = task;
  const job = JobSchema.parse(task.definition);
  const { date, next } = occurrence(task, trigger, now);
  if (trigger === "schedule" && !receipt) await advance(client, task, next);
  let affected = 0;
  let issue = reading && "error" in reading ? reading : undefined;
  await client.query("savepoint job_action");
  try {
    await client.query("set local statement_timeout='5s'; set local lock_timeout='1500ms'");
    const sample = reading && "value" in reading ? reading.value : undefined;
    if (sample) await sample.recheck(client);
    if (!issue) affected = (await execute(client, appId, name, job, date, sample?.result)).rows;
    await client.query("release savepoint job_action");
  } catch (reason) {
    await client.query("rollback to savepoint job_action");
    issue = diagnostic(reason);
  }
  const { ok: _ok, error, ...detail } = issue ?? { ok: true, error: null };
  const metadata = Object.keys(detail).length ? JobDiagnosticSchema.parse(detail) : null;
  if ((error === "JOB_ACCESS" || error === "JOB_AUTH") && ["app_snapshot", "api_snapshot", "script"].includes(job.action.type)) {
    await client.query("update milk.jobs set enabled=false,next_run=null where app_id=$1 and name=$2", [appId, name]);
  }
  const duration = Math.round(performance.now() - started);
  const { rows } = receipt ? await client.query<Row>(`update milk.job_runs set duration_ms=$2,affected=$3,error=$4,diagnostic=$5
    where id=$1 returning ${fields}`, [receipt, duration, affected, error, metadata]) : await client.query<Row>(`insert into milk.job_runs
      (app_id,name,version,trigger,scheduled_at,started_at,duration_ms,affected,error,diagnostic)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning ${fields}`,
  [appId, name, version, trigger, date, now, duration, affected, error, metadata]);
  // Keep the 200-row bound. A busy hourly source must not evict the last
  // automatic run or the last successful delivery of a weekly sibling.
  await client.query(`with receipts as (
    select id,started_at,trigger,
      row_number() over (partition by name,trigger order by scheduled_at desc,started_at desc,id desc) as latest,
      row_number() over (partition by name,trigger,(error is null and affected>0)
        order by scheduled_at desc,started_at desc,id desc) as latest_by_result,
      error is null and affected>0 as delivered
    from milk.job_runs r where app_id=$1 and version=$2 and trigger='schedule'
      and exists (select from milk.jobs j where j.app_id=r.app_id and j.name=r.name)
  ), expired as (
    select id from milk.job_runs where app_id=$1
    order by (id in (select id from receipts where latest=1 or (latest_by_result=1 and delivered))) desc,
      started_at desc,id desc offset 200
  ) delete from milk.job_runs where id in (select id from expired)`, [appId, version]);
  return entry(rows[0]);
}

// Database-only jobs need one transaction. External snapshots reserve the
// occurrence, release all database locks for the request, then recheck and commit.
// A provider context selects the independent external queue. A slow provider
// must never delay local updates or the preview reaper.
export async function runDue(pool: Pool, ctx?: ServiceContext, simulation = false): Promise<JobRun | undefined> {
  const pending = await new MetadataStore(pool).transaction<JobRun | Claim | undefined>(async client => {
    const { rows: [task] } = await client.query<Task & { now: Date }>(`
      select j.app_id,j.name,j.definition,j.next_run,a.version,now() as now
      from milk.jobs j join milk.apps a on a.id=j.app_id
      join milk.workspace_members w on w.organization_id=a.organization_id and w.user_id=a.owner_id
      where j.enabled and j.next_run<=now() and not w.disabled and a.version>0
        and (j.claim_until is null or j.claim_until<=now())
        and not exists (select from milk.job_tests t where t.app_id=j.app_id and t.name=j.name
          and t.result is null and t.started_at>clock_timestamp()-interval '60 seconds')
        and (j.definition#>>'{action,type}' in ('stripe_balance','api_snapshot','script'))=$1::boolean
        and (not $2::boolean or j.definition#>>'{action,type}'<>'app_snapshot')
        and (not $3::boolean or (j.definition#>>'{action,type}'='script'
          and j.definition#>>'{action,source,type}' is distinct from 'api'))
      order by j.next_run,j.app_id,j.name limit 1
      for no key update of a skip locked for update of j skip locked for share of w skip locked`, [!!ctx, simulation, !!ctx?.simulation]);
    if (task) return await begin(client, task, "schedule", task.now);
  });
  return pending && "token" in pending ? finish(ctx!, pending) : pending;
}

export function startJobs(ctx: ServiceContext) {
  const local = startWorker(ctx.pool, undefined, ctx.simulation);
  const external = startWorker(ctx.pool, ctx);
  return async () => { await Promise.all([local(), external()]); };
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
