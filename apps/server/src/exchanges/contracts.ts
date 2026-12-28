import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import {
  AppImportSchema, appFixture, exportIssue, type AppExchangeReview, type AppExport, type AppImport,
  type DatabaseSchema, type Job, type Manifest,
} from "../../../../packages/core/src/index.js";
import { jsonObject } from "../../../../packages/core/src/records.js";
import { checkPayload } from "../connections/contracts.js";
import { fail } from "../publisher/errors.js";

export type Grant = {
  id: string; source_id: string; target_id: string; operation: string;
  recipe: AppExport; inputs: Record<string, string>; interactive: boolean; scheduled: boolean; revision: string;
};

// JSON object order is immaterial. The permitted fields of an insert form a
// set, so moving a field up in the editor must not invalidate existing links.
export function recipe(operation: AppExport) {
  return operation.type === "insert" ? { ...operation, fields: [...operation.fields].sort() } : operation;
}

export function inputs(operation: AppExport, schema: DatabaseSchema) {
  return operation.type === "metric" ? {} :
    Object.fromEntries(operation.fields.map(name => [name, schema.tables[operation.table].columns[name]]));
}

export function matches(grant: Grant, operation?: AppExport, schema?: DatabaseSchema) {
  return !!operation && !!schema && !exportIssue(operation, schema) && isDeepStrictEqual(grant.recipe, recipe(operation)) &&
    isDeepStrictEqual(grant.inputs, inputs(operation, schema));
}

// No table name, filter, private column or arbitrary metadata goes to the consumer.
export function offered(grant: Grant): AppImport {
  return AppImportSchema.parse({
    source: grant.source_id, operation: grant.operation, contract: grant.id,
    interactive: grant.interactive, scheduled: grant.scheduled, type: grant.recipe.type,
    ...(grant.recipe.type === "insert" && { fields: grant.inputs }),
  });
}

// Owners can import fewer capabilities than offered. A live call checks only
// the mode it needs, so disabling interactive use need not stop an approved job.
export function permitted(grant: Grant, action: AppImport, mode?: "interactive" | "scheduled") {
  return allows(offered(grant), action, mode);
}

export function allows(grant: AppImport, action: AppImport, mode?: "interactive" | "scheduled") {
  if (mode ? !grant[mode] || !action[mode] :
    (action.interactive && !grant.interactive) || (action.scheduled && !grant.scheduled)) return false;
  return isDeepStrictEqual(action, { ...grant, interactive: action.interactive, scheduled: action.scheduled });
}

export function jobContract(job: Job, imports?: Record<string, AppImport>) {
  const { action } = job;
  if (action.type !== "app_snapshot" || !imports || !Object.hasOwn(imports, action.app)) return null;
  return imports[action.app].contract;
}

// Freeze both consumed and provided contracts in the same order during
// publication, including reciprocal links. No locks are needed for previews.
async function links(db: PoolClient, appId: string, imports: Record<string, AppImport>, activate: boolean) {
  const { rows } = await db.query<Grant & { active: boolean }>(`
    select g.*,not (s.disabled or t.disabled) as active from milk.app_exchanges g
    join milk.apps a on a.id=g.source_id
    join milk.apps b on b.id=g.target_id
    join milk.workspace_members s on s.organization_id=g.organization_id and s.user_id=a.owner_id
    join milk.workspace_members t on t.organization_id=g.organization_id and t.user_id=b.owner_id
    where (g.target_id=$1 and g.id=any($2::uuid[])) or ($3 and g.source_id=$1)
    order by g.id` + (activate ? " for update of g for share of s,t" : ""),
  [appId, Object.values(imports).map(action => action.contract), activate]);
  return rows;
}

function status(rows: Awaited<ReturnType<typeof links>>, appId: string, action: AppImport) {
  const grant = rows.find(row => row.target_id === appId && row.id === action.contract);
  if (!grant?.active) return "missing";
  return permitted(grant, action) ? "ready" : "changed";
}

// Revoke a producer's offers (and inbound rights on transfer or deletion).
// A concurrent run already holds its job row and may be waiting on this
// release. Skip it here: the run rechecks the grant and pauses on JOB_ACCESS.
export async function withdraw(db: PoolClient, appId: string, scope: "all" | "exports" | string[]) {
  await db.query(`with revoked as (
      delete from milk.app_exchanges
      where (source_id=$1 and ($2::uuid[] is null or id=any($2))) or ($3 and target_id=$1)
      returning id
    ), paused as (
      select j.app_id,j.name from milk.jobs j join revoked r on r.id=j.exchange_id
      where j.enabled for update of j skip locked
    )
    update milk.jobs j set enabled=false,next_run=null from paused p
      where j.app_id=p.app_id and j.name=p.name`, [appId, Array.isArray(scope) ? scope : null, scope === "all"]);
}

export async function activateExchanges(db: PoolClient, appId: string, manifest: Manifest, schema?: DatabaseSchema) {
  const imports = manifest.services?.imports ?? {};
  const exports = manifest.services?.exports ?? {};
  if (!Object.keys(imports).length && !Object.keys(exports).length) {
    // Includes rollback to a version predating all exports.
    return withdraw(db, appId, "exports");
  }
  const rows = await links(db, appId, imports, true);
  for (const [name, action] of Object.entries(imports)) {
    const current = status(rows, appId, action);
    if (current === "missing") fail(409, "APP_NOT_CONNECTED", "Request access to the shared operation for " + name + ".");
    if (current === "changed") fail(409, "APP_CONTRACT_CHANGED", "Update the shared operation for " + name + ".");
  }
  const remove = rows.filter(row => row.source_id === appId && (!Object.hasOwn(exports, row.operation) ||
    !matches(row, exports[row.operation], schema)));
  if (remove.length) await withdraw(db, appId, remove.map(r => r.id));
}

export function fixtureGroup(file: string | null, group: "$api" | "$apps") {
  try {
    if (!file || file.length > 349528) return;
    const bytes = Buffer.from(file, "base64");
    if (bytes.length > 256 * 1024 || bytes.toString("base64") !== file) return;
    const data = jsonObject.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)));
    const mock = jsonObject.parse(data[group]);
    checkPayload(mock);
    return mock;
  } catch { return; }
}

export async function exchangeReview(db: PoolClient, appId: string, manifest: Manifest,
  file: string | null, simulation = false): Promise<AppExchangeReview[] | undefined> {
  const imports = manifest.services?.imports;
  if (!imports || !Object.keys(imports).length) return;
  const rows = simulation ? [] : await links(db, appId, imports, false);
  const mock = fixtureGroup(file, "$apps");
  return Object.entries(imports).map(([name, definition]) => {
    const example = mock && Object.hasOwn(mock, name) ? mock[name] : undefined;
    return {
      name, definition, status: simulation ? "simulated" : status(rows, appId, definition),
      fixture: example === undefined ? "missing" : appFixture(definition, example) ? "ready" : "invalid",
    };
  });
}
