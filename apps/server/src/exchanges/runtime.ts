import { createHash } from "node:crypto";
import { escapeIdentifier as ident, type PoolClient } from "pg";
import {
  AppExportSchema, appFixture, appInputIssue, type AppCall, type AppImport, type AppResult,
  type Job, type Manifest,
} from "../../../../packages/core/src/index.js";
import { MetadataStore } from "../base/index.js";
import { analytics } from "../data/analytics.js";
import { changed } from "../data/changes.js";
import { definition, extendsSchema } from "../data/validation.js";
import type { Scope } from "../runtime/access.js";
import { problem, ServiceError, type ServiceContext } from "../services/common.js";
import { fixtureGroup, matches, permitted, type Grant } from "./contracts.js";

type Modes = "scheduled" | "interactive";
type Consumer = { id: string; organization_id: string; version: number };
type Imported = NonNullable<Manifest["services"]>["imports"];
type Producer = Grant & {
  organization_id: string; version: number; operation_definition: unknown; db_schema: unknown;
  definition: unknown; schema_name: string; role_name: string;
};

function declare(imports: Imported, name: string, mode: Modes) {
  if (!imports || !Object.hasOwn(imports, name)) problem(403, "UNDECLARED_SERVICE");
  const action = imports[name];
  if (!action[mode]) problem(403, "APP_MODE");
  return action;
}

async function simulate(ctx: ServiceContext, scope: Scope, action: AppImport, name: string) {
  const { rows: [row] } = await ctx.pool.query<{ file: string | null }>(`
    select r.source->>'milk/fixtures.json' as file from milk.apps a
    join milk.revisions r on r.app_id=a.id and r.id=$2
    where a.id=$1 and a.organization_id=$3 and
      (case when $4 then exists(select from milk.open_previews p where p.id=r.id)
        else r.id=a.revision_id end)`,
  [scope.appId, scope.revisionId, scope.organizationId ?? "default", scope.environment === "preview"]);
  if (!row) problem(409, "STALE_REVISION");
  const examples = fixtureGroup(row.file, "$apps");
  if (!examples || !Object.hasOwn(examples, name)) problem(409, "APP_FIXTURE_MISSING");
  return appFixture(action, examples[name]) ?? problem(409, "APP_FIXTURE_INVALID");
}

// Pin the caller and both owners while the operation commits. A project
// grant does not require the caller to belong to the producer app.
async function consumer(db: PoolClient, scope: Scope): Promise<Consumer> {
  const org = scope.organizationId ?? "default";
  const { rows: [app] } = await db.query<Consumer & { owner_id: string; organization_access: boolean }>(`
    select a.id,a.organization_id,a.version,a.owner_id,a.organization_access from milk.apps a
    join milk.workspace_members w on w.organization_id=a.organization_id and w.user_id=$4 and not w.disabled
    join milk.workspace_members o on o.organization_id=a.organization_id and o.user_id=a.owner_id and not o.disabled
    where a.id=$1 and a.organization_id=$2 and a.revision_id=$3 and a.version>0 for share of a,o,w`,
  [scope.appId, org, scope.revisionId, scope.actorId]);
  if (!app) problem(403, "FORBIDDEN");
  if (app.owner_id !== scope.actorId && !app.organization_access) {
    const member = await db.query("select from milk.app_members where app_id=$1 and user_id=$2 for share",
      [app.id, scope.actorId]);
    if (!member.rowCount) problem(403, "FORBIDDEN");
  }
  return app;
}

// A producer is always its published database. Lock its identity before
// loading its active schema: a rollout can change the pointer while waiting.
// KEY SHARE excludes the publisher's FOR UPDATE, yet lets two apps read each
// other on the same tick (the local scheduler uses NO KEY UPDATE).
async function producer(db: PoolClient, target: Consumer, action: AppImport, mode: Modes) {
  const params = [action.source, target.organization_id, target.id, action.contract];
  const locked = await db.query(`select from milk.apps a
    join milk.app_exchanges g on g.source_id=a.id and g.organization_id=a.organization_id
    where a.id=$1 and a.organization_id=$2 and g.target_id=$3 and g.id=$4
    for key share of a for share of g`, params);
  if (!locked.rowCount) problem(403, "APP_NOT_CONNECTED");
  const { rows: [grant] } = await db.query<Producer>(`select g.*,a.version,r.db_schema,
      r.manifest->'services'->'exports'->g.operation as operation_definition,e.definition,e.schema_name,e.role_name
    from milk.apps a join milk.app_exchanges g on g.source_id=a.id and g.organization_id=a.organization_id
    join milk.workspace_members w on w.user_id=a.owner_id and w.organization_id=a.organization_id and not w.disabled
    join milk.revisions r on r.app_id=a.id and r.id=a.revision_id
    join milk.environments e on e.app_id=a.id and e.environment='production' and e.revision_id=r.id
    where a.id=$1 and a.organization_id=$2 and g.target_id=$3 and g.id=$4 for share of w`, params);
  if (!grant) problem(403, "APP_NOT_CONNECTED");
  if (!grant[mode]) problem(403, "APP_MODE");
  if (!permitted(grant, action, mode)) problem(409, "APP_CONTRACT_CHANGED");
  const schema = definition(grant.db_schema);
  const operation = AppExportSchema.safeParse(grant.operation_definition).data;
  if (!operation || !matches(grant, operation, schema)) problem(409, "APP_CONTRACT_CHANGED");
  extendsSchema(schema, definition(grant.definition));
  const { schema_name: profile, role_name: role } = grant;
  if (!/^milk_data_[0-9a-f]{32}$/.test(profile) || role !== profile.replace("milk_data_", "milk_role_")) {
    problem(503, "UNAVAILABLE");
  }
  return { grant, operation, scope: { schema, profile, role, actorId: "app/" + target.id } };
}

type Source = Awaited<ReturnType<typeof producer>>;
async function metric(db: PoolClient, { operation, scope }: Source) {
  if (operation.type !== "metric") problem(403, "APP_MODE");
  const { aggregate, table, column, where } = operation;
  const [row] = await analytics(db, scope, {
    table, action: "aggregate",
    metrics: { value: aggregate === "count" ? "count" : { op: aggregate, column: column! } },
    filters: Object.entries(where ?? {}).map(([column, value]) => ({ column, value })),
  });
  await db.query("set local role none");
  if (typeof row?.value !== "number" || !Number.isFinite(row.value)) problem(503, "APP_UNAVAILABLE");
  return row.value;
}

const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

// An idempotency key belongs to a single operation between two projects.
// The receipt, the row and its change notification all commit atomically.
async function insert(db: PoolClient, { operation, scope, grant }: Source, call: AppCall) {
  if (operation.type !== "insert" || !call.idempotencyKey) problem(400, "APP_INPUT");
  const key = digest(call.idempotencyKey);
  const fields = [...operation.fields].sort();
  const values = fields.map(name => call.input[name]);
  const fingerprint = digest(values);
  const { rows: [prior] } = await db.query<{ receipt: string; fingerprint: string }>(`
    select receipt,fingerprint from milk.exchange_receipts where contract=$1 and request_key=$2`, [grant.id, key]);
  if (prior) {
    if (prior.fingerprint !== fingerprint) problem(409, "APP_IDEMPOTENCY_CONFLICT");
    return { id: prior.receipt, replayed: true };
  }
  const { rows: [saved] } = await db.query<{ receipt: string }>(`
    insert into milk.exchange_receipts(contract,request_key,fingerprint) values ($1,$2,$3) returning receipt`,
  [grant.id, key, fingerprint]);
  await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: scope.actorId })]);
  await db.query("set local role " + ident(scope.role));
  const table = ident(scope.profile) + "." + ident(operation.table);
  const columns = fields.map(ident).join(",");
  const placeholders = fields.map((_, i) => "$" + (i + 1)).join(",");
  await db.query("insert into " + table + " (" + columns + ") values (" + placeholders + ")", values);
  await db.query("set local role none");
  await changed(db, scope, operation.table);
  return { id: saved.receipt, replayed: false };
}

async function trace(db: PoolClient, source: Source, target: Consumer, actor: string, mode: Modes) {
  const { grant } = source;
  const params = [grant.source_id, target.id, grant.operation];
  await db.query("select pg_advisory_xact_lock(hashtext('milk.exchange'), hashtext($1))", [grant.id]);
  await db.query(`delete from milk.exchange_events where source_id=$1 and target_id=$2
    and operation=$3 and created_at<now()-interval '24 hours'`, params);
  const { rows: [usage] } = await db.query<{ total: number; recent: number }>(`
    select count(*)::int as total,count(*) filter(where actor_id=$4 and
      created_at>=now()-interval '1 minute')::int as recent from milk.exchange_events
    where source_id=$1 and target_id=$2 and operation=$3 and mode=$5`, [...params, actor, mode]);
  if (usage.total >= 5000 || usage.recent >= 30) problem(429, "APP_RATE_LIMIT");
  return async (status: "ok" | "replayed" | "failed") => {
    await db.query(`insert into milk.exchange_events
        (source_id,target_id,operation,organization_id,source_version,target_version,mode,actor_id,status)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [...params, target.organization_id, grant.version, target.version, mode, actor, status]);
  };
}

export async function callApp(ctx: ServiceContext, scope: Scope, manifest: Manifest, call: AppCall): Promise<AppResult> {
  if (scope.guestSession) problem(403, "FORBIDDEN");
  const action = declare(manifest.services?.imports, call.name, "interactive");
  if (appInputIssue(action, call.input, call.idempotencyKey)) problem(400, "APP_INPUT");
  if (ctx.simulation || scope.environment === "preview") return simulate(ctx, scope, action, call.name);
  const result = await new MetadataStore(ctx.pool).transaction(async db => {
    await db.query("set local statement_timeout='5s'; set local lock_timeout='1500ms'");
    const target = await consumer(db, scope);
    const source = await producer(db, target, action, "interactive");
    const log = await trace(db, source, target, scope.actorId, "interactive");
    await db.query("savepoint exchange_action");
    try {
      if (action.type === "metric") {
        const value = await metric(db, source);
        await log("ok");
        return { value, simulated: false };
      }
      const { id, replayed } = await insert(db, source, call);
      await log(replayed ? "replayed" : "ok");
      return { id, simulated: false };
    } catch (error) {
      await db.query("rollback to savepoint exchange_action");
      await log("failed");
      return error instanceof ServiceError ? error : new ServiceError(503, "APP_UNAVAILABLE");
    }
  });
  if (result instanceof ServiceError) throw result;
  return result;
}

// Already in the job transaction. Never execute commands in the background.
// A failed write in the receiving project rolls back this trace as well.
export async function snapshot(db: PoolClient, target: Consumer, imports: Imported, name: string, job: Job) {
  if (job.action.type !== "app_snapshot") problem(403, "APP_MODE");
  const action = declare(imports, job.action.app, "scheduled");
  const source = await producer(db, target, action, "scheduled");
  const log = await trace(db, source, target, "job/" + name, "scheduled");
  const value = await metric(db, source);
  await log("ok");
  return value;
}
