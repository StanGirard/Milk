import { escapeIdentifier as ident, type PoolClient } from "pg";
import type { ApiCall, Job, Manifest } from "../../../../packages/core/src/index.js";
import { jobIssue } from "../../../../packages/core/src/schedules.js";
import { definition, extendsSchema, revisionSchema } from "../data/validation.js";
import type { Scope } from "../runtime/access.js";
import { problem } from "../services/common.js";

// The target is always derived from an immutable, active job. A draft can
// only see its own preview environment, even if a live table has the same name.
export async function jobDatabase(client: PoolClient, appId: string, name: string, job: Job, scope?: Scope) {
  type Environment = {
    schema_name: string; role_name: string; definition: unknown; id: string; organization_id: string;
    version: number; imports?: NonNullable<Manifest["services"]>["imports"]; db_schema: unknown; file: string;
  };
  const { rows: [db] } = await client.query<Environment>(`select e.schema_name,e.role_name,e.definition,
    a.id,a.organization_id,a.version,r.manifest#>'{services,imports}' as imports,
    r.db_schema, case when r.db_schema is null then r.source ->> (r.manifest #>> '{services,database,schema}') end as file
    from milk.apps a join milk.revisions r on r.app_id=a.id and r.id=coalesce($4,a.revision_id)
    join milk.environments e on e.app_id=a.id and e.environment=$5 and e.revision_id=r.id and e.retired_at is null
    join milk.workspace_members w on w.organization_id=a.organization_id and w.user_id=a.owner_id and not w.disabled
    where a.id=$1 and e.schema_name ~ '^milk_data_[0-9a-f]{32}$'
      and e.role_name=replace(e.schema_name,'milk_data_','milk_role_')
      and ($4::text is null or (a.owner_id=$6 and a.organization_id=$7))
      and ((e.environment='production' and r.id=a.revision_id) or (e.environment='preview' and
        exists(select from milk.open_previews p where p.app_id=a.id and p.id=r.id)))
      and r.manifest->'services'->'jobs'->$2::text=$3::jsonb for key share of a for share of w`,
  [appId, name, job, scope?.revisionId ?? null, scope?.environment ?? "production", scope?.actorId, scope?.organizationId]);
  if (!db?.db_schema && !db?.file) problem(409, "JOB_ACCESS");
  const schema = db.db_schema ? definition(db.db_schema) : revisionSchema(db.file);
  extendsSchema(schema, definition(db.definition));
  if (jobIssue(job, schema)) problem(400, "JOB_INPUT");
  return { ...db, schema };
}

export async function jobRole(client: PoolClient, role: string, name: string) {
  await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: "job/" + name, milk_job: true })]);
  await client.query("set local role " + ident(role));
}

export async function sourceRows(client: PoolClient, scope: Scope, name: string, job: Job) {
  const { action } = job;
  if (action.type !== "script" || action.source?.type !== "rows") problem(400, "JOB_INPUT");
  const { table, columns, limit } = action.source;
  await client.query("set local statement_timeout='5s'; set local lock_timeout='1500ms'");
  const db = await jobDatabase(client, scope.appId, name, job, scope);
  await jobRole(client, db.role_name, name);
  // Bound the selection in PostgreSQL before it crosses into Node. No hidden
  // author ID or extra column is ever passed to the interpreter.
  const path = ident(db.schema_name) + "." + ident(table);
  const { rows } = await client.query<{ value: ApiCall["input"] | null }>(`
    with selected as materialized (
      select ${columns.map(ident).join(", ")} from ${path} order by created_at desc,id desc limit $1
    ), measured as (
      select row_to_json(selected) as value, row_number() over () as position from selected
    )
    select case when sum(octet_length(value::text)) over ()<=1048576 then value end as value
    from measured order by position`, [limit]);
  await client.query("set local role none");
  return rows.map(({ value }) => value ?? problem(413, "JOB_SOURCE_SIZE"));
}
