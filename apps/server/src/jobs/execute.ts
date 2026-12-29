import { escapeIdentifier as ident, type PoolClient } from "pg";
import type { ApiCall, DatabaseSchema, Job, Manifest } from "../../../../packages/core/src/index.js";
import { localDay, snapshotValues } from "../../../../packages/core/src/api-snapshot.js";
import { problem } from "../services/common.js";
import { jobIssue } from "../../../../packages/core/src/schedules.js";
import { jobContract } from "../exchanges/contracts.js";
import { snapshot } from "../exchanges/runtime.js";
import { changed } from "../data/changes.js";
import { definition, extendsSchema, revisionSchema } from "../data/validation.js";

type Filters = Record<string, string | boolean | number | null>;
const aggregates = { count: "count", sum: "sum", min: "min", max: "max", avg: "avg" };

type Reading = ApiCall["input"][string];

// The only operations are an insert or a filtered update. Names are checked
// against the active revision, quoted, and never taken from an HTTP route.
function statement(namespace: string, schema: DatabaseSchema, job: Job, date: Date, reading?: Reading) {
  const values: unknown[] = [];
  const path = (table: string) => ident(namespace) + "." + ident(table);
  function bind(table: string, column: string, value: unknown) {
    const json = schema.tables[table].columns[column] === "json";
    values.push(json ? JSON.stringify(value) : value);
    return "$" + values.length + (json ? "::jsonb" : "");
  }
  function where(table: string, filters?: Filters) {
    return filters ? " where " + Object.entries(filters).map(([field, value]) =>
      ident(field) + " is not distinct from " + bind(table, field, value)).join(" and ") : "";
  }
  const source = job.action;
  if (source.type === "api_snapshot") {
    const { table } = source;
    const selected = reading === undefined ? undefined : snapshotValues(source.fields, schema.tables[table].columns, reading);
    if (!selected) problem(502, "JOB_FIELDS");
    // All values, including objects with "aggregate" or "clock" properties,
    // are data. Never pass a provider response through the job DSL.
    const columns = Object.keys(selected);
    const fields = columns.map(column => bind(table, column, selected[column]));
    const text = "insert into " + path(table) + " (" + columns.map(ident).join(",") + ") values (" + fields.join(",") + ")";
    return { text, values };
  }
  const amount = typeof reading === "number" ? reading : undefined;
  if (source.type === "stripe_balance" && !Number.isSafeInteger(amount)) throw new Error("Missing balance");
  if (source.type === "app_snapshot" && !Number.isFinite(amount)) throw new Error("Missing metric");
  const action: Extract<Job["action"], { type: "insert" | "update" }> = source.type === "stripe_balance"
    ? { type: "insert", table: source.table, values: { [source.amountColumn]: amount!, [source.currencyColumn]: source.currency } }
    : source.type === "app_snapshot"
      ? { type: "insert", table: source.table, values: { [source.column]: amount! } }
      : source;
  const { table } = action;
  const columns = Object.keys(action.values).map(ident);
  const fields = Object.entries(action.values).map(([column, input]) => {
    if (input === null || typeof input !== "object") return bind(table, column, input);
    if ("clock" in input) return bind(table, column, input.clock === "now" ? date.toISOString() : localDay(date, job.timezone));
    const key = input.aggregate === "count" ? "*" : ident(input.column!);
    return "(select coalesce(" + aggregates[input.aggregate] + "(" + key + "),0)::float8 from " +
      path(input.from) + where(input.from, input.where) + ")";
  });
  const sql = action.type === "insert"
    ? "insert into " + path(table) + " (" + columns.join(",") + ") values (" + fields.join(",") + ")"
    : "update " + path(table) + " set " + columns.map((col, i) => col + "=" + fields[i]).join(",") + where(table, action.where);
  return { text: sql, values };
}

// Called with the app locked by publication. Narrow the metadata owner's
// privileges to the app role for each write, including column grants and RLS.
export async function install(client: PoolClient, appId: string, jobs: NonNullable<Manifest["services"]>["jobs"] = {},
  imports?: NonNullable<Manifest["services"]>["imports"]) {
  const list = Object.entries(jobs);
  // A request begun under the old revision can no longer commit. A POST
  // has already advanced its clock, so publication never resends it.
  await client.query("update milk.jobs set claim=null,claim_until=null where app_id=$1 and claim is not null", [appId]);
  await client.query("delete from milk.jobs where app_id=$1 and not (name=any($2::text[]))", [appId, Object.keys(jobs)]);
  for (const [name, job] of list) {
    // Preserve the clock across frontend-only releases. Changing even a filter
    // needs a new opt-in. Deleted and later restored jobs start paused as well.
    await client.query(`insert into milk.jobs(app_id,name,definition,exchange_id) values($1,$2,$3,$4)
      on conflict (app_id,name) do update set definition=excluded.definition,exchange_id=excluded.exchange_id,
        enabled=false,next_run=null
      where milk.jobs.definition is distinct from excluded.definition
        or milk.jobs.exchange_id is distinct from excluded.exchange_id`, [appId, name, job, jobContract(job, imports)]);
  }
}

export async function execute(client: PoolClient, appId: string, name: string, job: Job, date: Date, external?: Reading) {
  const { rows: [db] } = await client.query(`select e.schema_name,e.role_name,e.definition,
    a.id,a.organization_id,a.version,r.manifest#>'{services,imports}' as imports,
    r.db_schema, case when r.db_schema is null then r.source ->> (r.manifest #>> '{services,database,schema}') end as file
    from milk.apps a join milk.revisions r on r.app_id=a.id and r.id=a.revision_id
    join milk.environments e on e.app_id=a.id and e.environment='production' and e.revision_id=r.id
    where a.id=$1 and e.schema_name ~ '^milk_data_[0-9a-f]{32}$'
      and e.role_name=replace(e.schema_name,'milk_data_','milk_role_')
      and r.manifest->'services'->'jobs'->$2::text=$3::jsonb`, [appId, name, job]);
  if (!db?.db_schema && !db?.file) throw new Error("Inactive job");
  const schema = db.db_schema ? definition(db.db_schema) : revisionSchema(db.file);
  extendsSchema(schema, definition(db.definition));
  if (jobIssue(job, schema)) throw new Error("Invalid job");
  const reading = job.action.type === "app_snapshot" ? await snapshot(client, db, db.imports, name, job) : external;
  const command = statement(db.schema_name, schema, job, date, reading);
  await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: "job/" + name, milk_job: true })]);
  await client.query("set local role " + ident(db.role_name));
  const result = await client.query(command);
  await client.query("set local role none");
  if (result.rowCount === null || result.rowCount > 1000) throw new RangeError("TOO_MANY_ROWS");
  if (result.rowCount) await changed(client, { schema, profile: db.schema_name, actorId: "job/" + name }, job.action.table);
  return result.rowCount;
}
