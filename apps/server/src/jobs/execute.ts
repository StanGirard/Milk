import { escapeIdentifier as ident, type PoolClient } from "pg";
import type { DatabaseSchema, Job, Manifest } from "../../../../packages/core/src/index.js";
import { jobIssue } from "../../../../packages/core/src/schedules.js";
import { definition, extendsSchema, revisionSchema } from "../data/validation.js";

type Filters = Record<string, string | boolean | number | null>;
const aggregates = { count: "count", sum: "sum", min: "min", max: "max", avg: "avg" };

function today(date: Date, zone = "UTC") {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

// The only operations are an insert or a filtered update. Names are checked
// against the active revision, quoted, and never taken from an HTTP route.
function statement(namespace: string, schema: DatabaseSchema, job: Job, date: Date) {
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
  const action = job.action;
  const { table } = action;
  const columns = Object.keys(action.values).map(ident);
  const fields = Object.entries(action.values).map(([column, input]) => {
    if (input === null || typeof input !== "object") return bind(table, column, input);
    if ("clock" in input) return bind(table, column, input.clock === "now" ? date.toISOString() : today(date, job.timezone));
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
export async function install(client: PoolClient, appId: string, jobs: NonNullable<Manifest["services"]>["jobs"] = {}) {
  const list = Object.entries(jobs);
  await client.query("delete from milk.jobs where app_id=$1 and not (name=any($2::text[]))", [appId, Object.keys(jobs)]);
  if (!list.length) return;
  const { rows: [db] } = await client.query(`select role_name, current_setting('server_version_num')::int as version
    from milk.environments where app_id=$1 and environment='production' and schema_name ~ '^milk_data_[0-9a-f]{32}$'
      and role_name=replace(schema_name,'milk_data_','milk_role_')`, [appId]);
  if (!db) throw new Error("Missing database for scheduled jobs");
  const flags = db.version >= 160000 ? " with inherit false, set true" : "";
  await client.query("grant " + ident(db.role_name) + " to current_user" + flags);
  for (const [name, job] of list) {
    // Preserve the clock across frontend-only releases. Changing even a filter
    // needs a new opt-in. Deleted and later restored jobs start paused as well.
    await client.query(`insert into milk.jobs(app_id,name,definition) values($1,$2,$3)
      on conflict (app_id,name) do update set definition=excluded.definition,enabled=false,next_run=null
      where milk.jobs.definition is distinct from excluded.definition`, [appId, name, job]);
  }
}

export async function execute(client: PoolClient, appId: string, name: string, job: Job, date: Date) {
  const { rows: [db] } = await client.query(`select e.schema_name,e.role_name,e.definition,
    r.source ->> (r.manifest #>> '{services,database,schema}') as file
    from milk.apps a join milk.revisions r on r.app_id=a.id and r.id=a.revision_id
    join milk.environments e on e.app_id=a.id and e.environment='production' and e.revision_id=r.id
    where a.id=$1 and e.schema_name ~ '^milk_data_[0-9a-f]{32}$'
      and e.role_name=replace(e.schema_name,'milk_data_','milk_role_')
      and r.manifest->'services'->'jobs'->$2::text=$3::jsonb`, [appId, name, job]);
  if (!db?.file) throw new Error("Inactive job");
  const schema = revisionSchema(db.file);
  extendsSchema(schema, definition(db.definition));
  if (jobIssue(job, schema)) throw new Error("Invalid job");
  const command = statement(db.schema_name, schema, job, date);
  await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: "job/" + name })]);
  await client.query("set local role " + ident(db.role_name));
  const result = await client.query(command);
  await client.query("set local role none");
  if (result.rowCount === null || result.rowCount > 1000) throw new RangeError("TOO_MANY_ROWS");
  return result.rowCount;
}
