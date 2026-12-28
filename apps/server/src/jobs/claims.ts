import type { PoolClient } from "pg";
import type { JobRun, Manifest } from "../../../../packages/core/src/index.js";
import { MetadataStore } from "../base/index.js";
import { readBalance } from "../integrations/runtime.js";
import { fail } from "../publisher/errors.js";
import type { Scope } from "../runtime/access.js";
import { ServiceError, type ServiceContext } from "../services/common.js";
import type { Task } from "./runner.js";

type Receipt = Awaited<ReturnType<typeof readBalance>>;
export type Reading = { value: Receipt } | { error: string };
export type Claim = {
  token: string; scope: Scope; manifest: Manifest; task: Task;
  trigger: JobRun["trigger"]; now: Date; started: number;
};

// Keep next_run unchanged until the transaction that appends the snapshot.
// An expired worker may finish its GET but can never publish over its successor.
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
  return {
    token: job.token, manifest: job.manifest, task, trigger, now, started: performance.now(),
    scope: { appId: task.app_id, actorId: job.actor, revisionId: job.revision, organizationId: job.org, environment: "production" },
  };
}

export function failure(reason: unknown) {
  if (reason instanceof ServiceError) {
    if (reason.code === "JOB_CURRENCY") return "JOB_CURRENCY";
    if (reason.status === 403 || reason.status === 409) return "JOB_ACCESS";
    if (reason.status === 429) return "JOB_RATE_LIMIT";
  }
  return "JOB_PROVIDER";
}

export async function collect(ctx: ServiceContext, pending: Claim,
  commit: (client: PoolClient, reading: Reading) => Promise<JobRun>): Promise<JobRun | undefined> {
  const { task, token, scope, manifest, trigger } = pending;
  const { action } = task.definition;
  if (action.type !== "stripe_balance") throw new Error("Missing external source");
  let reading: Reading;
  try {
    reading = { value: await readBalance(ctx, scope, manifest, action.api, action.currency) };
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
      trigger === "manual", task.next_run]);
    if (!current.rowCount) return;
    await client.query("update milk.jobs set claim=null,claim_until=null where app_id=$1 and name=$2", [task.app_id, task.name]);
    return commit(client, reading);
  });
}
