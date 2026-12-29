import { escapeIdentifier as ident, type PoolClient } from "pg";
import type { ApiCall, DatabaseSchema, Job, Manifest } from "../../../../packages/core/src/index.js";
import { inspectScript, inspectSnapshot, localDay, type Projection } from "../../../../packages/core/src/api-snapshot.js";
import { problem, ServiceError } from "../services/common.js";
import type { Scope } from "../runtime/access.js";
import { jobContract } from "../exchanges/contracts.js";
import { snapshot } from "../exchanges/runtime.js";
import { changed } from "../data/changes.js";
import { jobDatabase, jobRole } from "./database.js";

type Filters = Record<string, string | boolean | number | null>;
const aggregates = { count: "count", sum: "sum", min: "min", max: "max", avg: "avg" };

type Reading = ApiCall["input"][string];
export class ProjectionError extends ServiceError {
  constructor(readonly issue: Extract<Projection, { error: string }>) { super(502, issue.error); }
}

const casts = { json: "jsonb", text: "text", number: "double precision", boolean: "boolean" };

// The only operations are an insert or a filtered update. Names are checked
// against the active revision, quoted, and never taken from an HTTP route.
function statement(namespace: string, schema: DatabaseSchema, job: Job, date: Date, reading: Reading | undefined, test: boolean) {
  const values: unknown[] = [];
  const path = (table: string) => ident(namespace) + "." + ident(table);
  function bind(table: string, column: string, value: unknown) {
    const json = schema.tables[table].columns[column] === "json";
    values.push(json ? JSON.stringify(value) : value);
    return "$" + values.length + "::" + casts[schema.tables[table].columns[column]];
  }
  function where(table: string, filters?: Filters) {
    return filters ? " where " + Object.entries(filters).map(([field, value]) =>
      ident(field) + " is not distinct from " + bind(table, field, value)).join(" and ") : "";
  }
  function insert(table: string, names: string[], fields: string[]) {
    const columns = names.map(ident);
    const text = test
      ? "select " + fields.map((value, i) => value + " as " + columns[i]).join(",")
      : "insert into " + path(table) + " (" + columns.join(",") + ") values (" + fields.join(",") + ")";
    return { text, values, names };
  }
  const source = job.action;
  if (source.type === "api_snapshot" || source.type === "script") {
    if (reading === undefined) problem(502, "JOB_FIELDS");
    const { table } = source;
    const definition = schema.tables[table].columns;
    const projection = source.type === "script" ? inspectScript(definition, reading) : inspectSnapshot(source.fields, definition, reading);
    if ("error" in projection) throw new ProjectionError(projection);
    const selected = projection.values;
    // All values, including objects with "aggregate" or "clock" properties,
    // are data. Never pass a provider response through the job DSL.
    const columns = Object.keys(selected);
    const fields = columns.map(column => bind(table, column, selected[column]));
    return insert(table, columns, fields);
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
  const names = Object.keys(action.values);
  const fields = Object.entries(action.values).map(([column, input]) => {
    if (input === null || typeof input !== "object") return bind(table, column, input);
    if ("clock" in input) return bind(table, column, input.clock === "now" ? date.toISOString() : localDay(date, job.timezone));
    const key = input.aggregate === "count" ? "*" : ident(input.column!);
    return "(select coalesce(" + aggregates[input.aggregate] + "(" + key + "),0)::float8 from " +
      path(input.from) + where(input.from, input.where) + ")";
  });
  if (action.type === "insert") return insert(table, names, fields);
  const sql = test
    ? "select " + fields.join(",") + " from " + path(table) + where(table, action.where) + " limit 1001"
    : "update " + path(table) + " set " + names.map((col, i) => ident(col) + "=" + fields[i]).join(",") + where(table, action.where);
  return { text: sql, values, names };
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

// Tests evaluate the same values, casts, RLS and filters as real jobs using
// SELECT only. They never append, update, dispatch change events or move a clock.
export async function execute(client: PoolClient, appId: string, name: string, job: Job, date: Date,
  external?: Reading, test?: Scope) {
  const db = await jobDatabase(client, appId, name, job, test);
  const { schema } = db;
  const reading = job.action.type === "app_snapshot" ? await snapshot(client, db, db.imports, name, job) : external;
  const { text, values, names } = statement(db.schema_name, schema, job, date, reading, !!test);
  await jobRole(client, db.role_name, name);
  const result = await client.query({ text, values });
  await client.query("set local role none");
  if (result.rowCount === null || result.rowCount > 1000) throw new RangeError("TOO_MANY_ROWS");
  if (!test && result.rowCount) await changed(client, { schema, profile: db.schema_name, actorId: "job/" + name }, job.action.table);
  const sample = test && job.action.type !== "update" ? names.flatMap(name => {
    const value: unknown = result.rows[0]?.[name];
    return typeof value === "number" && Number.isFinite(value) || typeof value === "boolean" ? [{ name, value }] : [];
  }) : [];
  return { rows: result.rowCount, columns: names, sample };
}
