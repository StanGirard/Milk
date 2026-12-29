import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import {
  ApiPathSchema, IntegrationSchema, isStripePreset, JobDiagnosticSchema, JobResultSchema, JobTestsSchema, ManifestSchema,
  type Job, type JobTest, type Manifest,
} from "../../../../packages/core/src/index.js";
import { apiSource, snapshotInput } from "../../../../packages/core/src/api-snapshot.js";
import { jobContract } from "../exchanges/contracts.js";
import { fingerprint } from "../integrations/contracts.js";
import { hidden, type Access } from "../publisher/catalog.js";

type Receipt = {
  name: string; token: string; binding: string; started_at: Date; running: boolean;
  duration_ms: number | null; result: unknown; diagnostic: unknown;
};
type Connection = {
  name: string; definition: unknown; id: string; revision: string; enabled: boolean;
  grant: string; secret: string | null; expected: string | null;
};
type Exchange = { id: string; revision: string; source: string };
const digest = (...items: unknown[]) => createHash("sha256").update(JSON.stringify(items)).digest("hex");

function target(job: Job, row: Connection | undefined): JobTest["target"] {
  if (!row?.enabled) return;
  const definition = IntegrationSchema.parse(row.definition);
  if (definition.kind !== "http" || (row.expected && row.expected !== fingerprint(definition, row.name))) return;
  const op = definition.actions.find(operation => operation.name === row.name);
  if (!op) return;
  const request = apiSource(job.action);
  let path = op.path;
  if (request) {
    if (!op.execution || request.method !== op.method) return;
    if (op.dynamic) {
      try { path = ApiPathSchema.parse(snapshotInput(request, new Date(), job.timezone).input.path); }
      catch { return; }
    }
  } else if (job.action.type !== "stripe_balance" || !isStripePreset(definition) || path !== "/v1/balance") return;
  return { url: definition.origin + path, method: op.method, stream: !!definition.accept };
}

function status(record: Receipt | undefined, binding: string): Omit<JobTest, "name"> {
  if (!record) return { status: "untested" };
  const at = record.started_at.toISOString();
  if (record.binding !== binding) return { status: "stale", at };
  if (!record.result) return { status: record.running ? "running" : "unknown", at };
  const result = JobResultSchema.parse(record.result);
  if (!result.ok && record.diagnostic) Object.assign(result, JobDiagnosticSchema.parse(record.diagnostic));
  return { status: result.ok ? "passed" : result.error === "JOB_OUTCOME_UNKNOWN" ? "unknown" : "failed",
    at, durationMs: record.duration_ms ?? 0, result };
}

// Inspecting a revision must be cheap and free of any external request.
// Only an owner browser or an explicitly requested owner CLI test needs
// the destination and a dispatch stamp.
export async function inspectJobs(db: PoolClient, app: Access, revision: string, simulation: boolean, allowTest: boolean, diagnostics = false) {
  const { rows: [row] } = await db.query<{ manifest: Manifest; live: boolean }>(`
    select r.manifest,coalesce(r.id=a.revision_id,false) as live
      from milk.apps a join milk.revisions r on r.app_id=a.id
      where a.id=$1 and r.id=$2 and (r.id=a.revision_id or exists
        (select from milk.open_previews p where p.app_id=a.id and p.id=r.id))`, [app.id, revision]);
  if (!row) hidden();
  const manifest = ManifestSchema.parse(row.manifest);
  const jobs = Object.entries(manifest.services?.jobs ?? {});
  const { rows: receipts } = await db.query<Receipt>(`select name, token, binding, started_at, duration_ms, result,
    case when $3::boolean and diagnostic->>'token'=token::text then diagnostic->'data' end as diagnostic,
    result is null and started_at>clock_timestamp()-interval '60 seconds' as running
    from milk.job_tests where app_id=$1 and revision_id=$2`, [app.id, revision, diagnostics]);
  const { rows: busy } = await db.query<{ name: string }>(`
    select name from milk.jobs where app_id=$1 and claim_until>clock_timestamp()
    union select name from milk.job_tests where app_id=$1 and result is null
      and started_at>clock_timestamp()-interval '60 seconds'`, [app.id]);
  const apis = manifest.services?.api ?? [];
  const connections = !apis.length ? [] : (await db.query<Connection>(`
    select g.name,g.revision as grant,i.id,i.definition,i.revision,i.enabled,s.revision as secret,k.fingerprint as expected
      from milk.api_grants g join milk.integrations i on g.integration_id=i.id and g.organization_id=i.organization_id
      left join milk.secrets s on s.id=i.secret_id
      left join milk.action_contracts k on k.app_id=g.app_id and k.name=g.name and k.revision_id=$3
      where g.app_id=$1 and g.organization_id=$2 and (i.app_id is null or i.app_id=$1)
        and g.name=any($4::text[])`, [app.id, app.organization_id, revision, apis])).rows;
  const exchanges = !manifest.services?.imports ? [] : (await db.query<Exchange>(`
    select g.id,g.revision,a.revision_id as source from milk.app_exchanges g
      join milk.apps a on a.id=g.source_id join milk.workspace_members w
        on w.organization_id=g.organization_id and w.user_id=a.owner_id and not w.disabled
      where g.target_id=$1 and g.organization_id=$2 and g.scheduled`, [app.id, app.organization_id])).rows;
  const tests = jobs.map(([name, job]) => {
    const { action } = job;
    const api = action.type === "stripe_balance" ? action.api : apiSource(action)?.api;
    const record = receipts.find(r => r.name === name);
    const connection = connections.find(item => item.name === api);
    const destination = target(job, connection);
    const contract = jobContract(job, manifest.services?.imports);
    const exchange = exchanges.find(item => item.id === contract);
    const binding = digest(app.id, app.owner_id, app.version, revision, name,
      connection && [connection.id, connection.revision, connection.grant, connection.secret, connection.expected], exchange);
    const unavailable = simulation && (api || contract) ? "local" :
      (api && !destination) || (action.type === "app_snapshot" && !exchange) ? "access" :
      busy.some(row => row.name === name) ? "busy" : undefined;
    const owner = allowTest && app.role === "owner";
    const test: JobTest = { name, ...status(record, binding), ...(unavailable && { unavailable }),
      ...(owner && destination && { target: destination }),
      ...(owner && !unavailable && { stamp: digest(binding, record?.token) }) };
    return { job, binding, record, test };
  });
  return { live: row.live, manifest, tests, report: JobTestsSchema.parse({
    version: app.version, revisionId: revision, tests: tests.map(row => row.test),
  }) };
}
