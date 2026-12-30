import type { PoolClient } from "pg";
import { JobHealthSchema, JobProblemSchema, type JobStatus, type ScheduledReceipt } from "../../../../packages/core/src/index.js";
import { scheduleStatus } from "../../../../packages/core/src/job-health.js";
import type { Access } from "../publisher/catalog.js";

type Source = {
  name: string; expected: boolean; scheduled_at: Date | null; started_at: Date | null;
  affected: number; duration_ms: number; error: string | null; running: boolean; success: Date | null;
};

// The worker commits the scheduled receipt and the report row in the same
// transaction. Never infer a delivery from another job writing the same table,
// a preview, a manual run or the 40 most recent events across the whole app.
export async function health(client: PoolClient, app: Access, jobs: JobStatus[]) {
  const { rows } = await client.query<Source>(`select j.name,j.expected,r.scheduled_at,r.started_at,r.affected,r.duration_ms,r.error,
    j.claim=r.id and j.claim_until>clock_timestamp() as running,
    (select max(s.started_at) from milk.job_runs s where s.app_id=j.app_id and s.name=j.name
      and s.trigger='schedule' and s.version=$2 and s.error is null and s.affected>0) as success
    from milk.jobs j left join lateral (
      select id,scheduled_at,started_at,affected,duration_ms,error from milk.job_runs
      where app_id=j.app_id and name=j.name and trigger='schedule' and version=$2
        and (j.resumed_at is null or started_at>=j.resumed_at)
      order by scheduled_at desc,started_at desc,id desc limit 1
    ) r on true where j.app_id=$1`, [app.id, app.version]);
  const now = Date.now();
  const sources = jobs.map(job => {
    const row = rows.find(row => row.name === job.name)!;
    const error = row.error === null || row.running ? null : JobProblemSchema.safeParse(row.error).data ?? "UNKNOWN_ERROR";
    const last: ScheduledReceipt | undefined = row.scheduled_at && row.started_at ? {
      scheduledAt: row.scheduled_at.toISOString(), startedAt: row.started_at.toISOString(),
      rows: row.affected, error, ...(row.running && { running: true }),
      // An abandoned POST reservation has a zero placeholder and no finish.
      ...(!row.running && (error !== "JOB_OUTCOME_UNKNOWN" || row.duration_ms > 0) && { durationMs: row.duration_ms }),
    } : undefined;
    return {
      name: job.name, expected: job.definition.action.type !== "update" && row.expected,
      status: scheduleStatus(job, last, now), lastScheduled: last ?? null, lastSuccessAt: row.success?.toISOString() ?? null,
    };
  });
  return JobHealthSchema.parse({ version: app.version, revisionId: app.revision_id, checkedAt: new Date(now).toISOString(), sources });
}
