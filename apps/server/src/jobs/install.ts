import type { PoolClient } from "pg";
import type { Job, Manifest, ReleaseSchedule, SchedulePolicy } from "../../../../packages/core/src/index.js";
import { apiSource } from "../../../../packages/core/src/api-snapshot.js";
import { schedule } from "../../../../packages/core/src/schedules.js";
import { jobContract } from "../exchanges/contracts.js";
import type { Contracts } from "../integrations/contracts.js";

type State = { name: string; enabled: boolean; next_run: Date | null };
type Selection = { policy?: SchedulePolicy; contracts: Contracts; simulation?: boolean };

function existing(row: State, reason: ReleaseSchedule["reason"]): ReleaseSchedule {
  return { name: row.name, enabled: row.enabled, nextRun: row.next_run?.toISOString() ?? null, reason };
}

// A second approval of the same draft is read-only, even if a different
// activation policy is supplied or a schedule was suspended in the meantime.
export async function publishedSchedules(client: PoolClient, appId: string) {
  const { rows } = await client.query<State>(
    "select name,enabled,next_run from milk.jobs where app_id=$1 order by name", [appId]);
  return rows.map(row => existing(row, "already_published"));
}

function choose(job: Job, previous: State | undefined, { policy, contracts, simulation }: Selection): ReleaseSchedule["reason"] {
  if (previous && !previous.enabled) return "paused";
  if (!policy || policy === "paused") return "requested_pause";
  const { action } = job;
  // Auto-start append-only reports. A filtered UPDATE needs per-job approval.
  if (action.type === "update") return "manual_update";
  const source = apiSource(action);
  if (simulation && (source || action.type === "stripe_balance" || action.type === "app_snapshot")) return "unavailable";
  if (source) {
    const contract = contracts.get(source.api);
    if (!contract?.enabled || !contract.approved || !contract.signature.execution ||
        contract.signature.method !== source.method) return "unavailable";
    if (source.method === "POST" && policy !== "confirm-post") return "confirm_post";
  }
  if (action.type === "stripe_balance") {
    const stripe = contracts.get(action.api);
    if (!stripe?.enabled || !stripe.approved || stripe.signature.response !== "balance") return "unavailable";
  }
  return previous ? "restarted" : "started";
}

// The caller holds the app lock and has validated the release's grants and
// contracts in this transaction. No provider is contacted by this operation.
export async function install(client: PoolClient, appId: string, services: Manifest["services"], selection: Selection) {
  const jobs = services?.jobs ?? {};
  const old = await client.query<State>("select name,enabled,next_run from milk.jobs where app_id=$1 order by name for update", [appId]);
  const result: ReleaseSchedule[] = [];
  if (!old.rowCount && !Object.keys(jobs).length) return result;

  // Clear old in-flight reservations. A dispatched POST already advanced its
  // clock. An unchanged definition retains that clock and its exact pause state.
  await client.query("update milk.jobs set claim=null,claim_until=null where app_id=$1 and claim is not null", [appId]);
  await client.query("delete from milk.jobs where app_id=$1 and not (name=any($2::text[]))", [appId, Object.keys(jobs)]);
  for (const { name } of old.rows) {
    if (!Object.hasOwn(jobs, name)) result.push({ name, enabled: false, nextRun: null, reason: "removed" });
  }
  for (const [name, job] of Object.entries(jobs)) {
    const previous = old.rows.find(row => row.name === name);
    let reason = choose(job, previous, selection);
    const start = reason === "started" || reason === "restarted";
    const next = start ? schedule(job).nextRun() : null;
    if (start && !next) reason = "unscheduled";
    const changed = await client.query(`insert into milk.jobs(app_id,name,definition,exchange_id,enabled,next_run)
      values($1,$2,$3,$4,$5,$6)
      on conflict (app_id,name) do update set definition=excluded.definition,exchange_id=excluded.exchange_id,
        enabled=excluded.enabled,next_run=excluded.next_run,expected=true,resumed_at=null
      where milk.jobs.definition is distinct from excluded.definition
        or milk.jobs.exchange_id is distinct from excluded.exchange_id`,
    [appId, name, job, jobContract(job, services?.imports), !!next, next]);
    if (previous && !changed.rowCount) result.push(existing(previous, previous.enabled ? "unchanged" : "paused"));
    else result.push({ name, enabled: !!next, nextRun: next?.toISOString() ?? null, reason });
  }
  return result;
}
