import type { PoolClient } from "pg";
import type { JobRun, Manifest } from "../../../../packages/core/src/index.js";
import { MetadataStore } from "../base/index.js";
import { schedule } from "../../../../packages/core/src/schedules.js";
import { snapshotInput } from "../../../../packages/core/src/api-snapshot.js";
import { readBalance, scheduledApi } from "../integrations/runtime.js";
import { fail } from "../publisher/errors.js";
import type { Scope } from "../runtime/access.js";
import { ServiceError, type ServiceContext } from "../services/common.js";
import type { Task } from "./runner.js";

type Receipt = Awaited<ReturnType<typeof scheduledApi>>;
export type Reading = { value: Receipt } | { error: string };
export type Claim = {
  token: string; scope: Scope; manifest: Manifest; task: Task;
  trigger: JobRun["trigger"]; now: Date; started: number; receipt?: string;
};

// A delayed worker takes one fresh snapshot, not one copy of today's
// result for every missed tick. Resolve time variables against that slot.
export function occurrence(task: Task, trigger: Claim["trigger"], now: Date) {
  if (trigger === "manual") return { date: now, next: task.next_run };
  const clock = schedule(task.definition);
  let date = task.next_run!;
  if (now.getTime() - date.getTime() >= 60_000) {
    date = clock.previousRuns(1, new Date(now.getTime() + 1000))[0] ?? date;
  }
  return { date, next: clock.nextRun(now) };
}

export async function advance(client: PoolClient, task: Task, next: Date | null) {
  await client.query("update milk.jobs set next_run=$3, enabled=($3::timestamptz is not null) where app_id=$1 and name=$2",
    [task.app_id, task.name, next]);
}

// Reads keep their slot until the transaction that appends the snapshot.
// An expired worker may finish a GET but cannot write over its successor.
export async function reserve(client: PoolClient, task: Task, trigger: Claim["trigger"], now: Date): Promise<Claim> {
  const { rows: [job] } = await client.query<{ token: string; actor: string; org: string; revision: string; manifest: Manifest }>(`
    update milk.jobs j set claim=gen_random_uuid(),claim_until=clock_timestamp()+interval '60 seconds'
    from milk.apps a join milk.revisions r on r.app_id=a.id and r.id=a.revision_id
    where a.id=$1 and a.version=$2 and j.app_id=a.id and j.name=$3 and j.definition=$4::jsonb
      and (j.claim_until is null or j.claim_until<=clock_timestamp())
      and r.manifest->'services'->'jobs'->$3::text=j.definition
    returning j.claim as token,a.owner_id as actor,a.organization_id as org,a.revision_id as revision,r.manifest`,
  [task.app_id, task.version, task.name, task.definition]);
  if (!job) fail(409, "JOB_BUSY", "A run is already in progress. Refresh the job history.");
  const { action } = task.definition;
  const post = action.type === "api_snapshot" && action.method === "POST";
  if (post) {
    // POST may have side effects. Reserve its slot durably *before* dispatch.
    // Even a process restart or a new release must not replay that occurrence.
    const { date, next } = occurrence(task, trigger, now);
    if (trigger === "schedule") await advance(client, task, next);
    await client.query(`insert into milk.job_runs
      (id,app_id,name,version,trigger,scheduled_at,started_at,duration_ms,affected,error)
      values ($1,$2,$3,$4,$5,$6,$7,0,0,'JOB_OUTCOME_UNKNOWN')`,
    [job.token, task.app_id, task.name, task.version, trigger, date, now]);
  }
  return {
    token: job.token, manifest: job.manifest, task, trigger, now, started: performance.now(),
    ...(post && { receipt: job.token }),
    scope: { appId: task.app_id, actorId: job.actor, revisionId: job.revision, organizationId: job.org, environment: "production" },
  };
}

export function failure(reason: unknown) {
  if (reason instanceof ServiceError) {
    if (reason.code === "JOB_CURRENCY" || reason.code === "JOB_FIELDS") return reason.code;
    if (reason.code === "API_OUTCOME_UNKNOWN") return "JOB_OUTCOME_UNKNOWN";
    if (reason.code === "API_SENT") return "JOB_SENT";
    if (reason.code === "API_INPUT") return "JOB_INPUT";
    if (reason.status === 403 || reason.status === 409) return "JOB_ACCESS";
    if (reason.status === 429) return "JOB_RATE_LIMIT";
  }
  return "JOB_PROVIDER";
}

export async function collect(ctx: ServiceContext, pending: Claim,
  commit: (client: PoolClient, reading: Reading) => Promise<JobRun>): Promise<JobRun | undefined> {
  const { task, token, scope, manifest, trigger } = pending;
  const { action } = task.definition;
  if (action.type !== "stripe_balance" && action.type !== "api_snapshot") throw new Error("Missing external source");
  // Cancellation during credential lookup or rate limiting must also stop
  // dispatch, especially for a POST that can have remote side effects.
  const beforeSend = async () => {
    const current = await ctx.pool.query(`select from milk.jobs
      where app_id=$1 and name=$2 and claim=$3 and claim_until>clock_timestamp()`,
    [task.app_id, task.name, token]);
    if (!current.rowCount) throw new ServiceError(409, "JOB_ACCESS");
  };
  let reading: Reading;
  try {
    if (action.type === "stripe_balance") {
      const { amount, recheck } = await readBalance(ctx, scope, manifest, action.api, action.currency, beforeSend);
      reading = { value: { result: amount, recheck } };
    } else {
      const { date } = occurrence(task, trigger, pending.now);
      const call = snapshotInput(action, date, task.definition.timezone);
      reading = { value: await scheduledApi(ctx, scope, manifest, call, beforeSend) };
    }
  } catch (reason) {
    reading = { error: failure(reason) };
  }
  return new MetadataStore(ctx.pool).transaction(async client => {
    const current = await client.query(`
      select from milk.jobs j join milk.apps a on a.id=j.app_id
      join milk.workspace_members w on w.organization_id=a.organization_id and w.user_id=a.owner_id
      where j.app_id=$1 and j.name=$2 and j.claim=$3 and j.claim_until>clock_timestamp()
        and a.owner_id=$4 and a.revision_id=$5 and a.version=$6 and not w.disabled
        and j.definition=$7::jsonb and ($8::boolean or (j.enabled and date_trunc('milliseconds', j.next_run)=$9))
      for update of a,j for share of w`,
    [task.app_id, task.name, token, scope.actorId, scope.revisionId, task.version, task.definition,
      trigger === "manual" || !!pending.receipt, task.next_run]);
    if (!current.rowCount) return;
    await client.query("update milk.jobs set claim=null,claim_until=null where app_id=$1 and name=$2", [task.app_id, task.name]);
    return commit(client, reading);
  });
}
