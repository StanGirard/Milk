import type { PoolClient } from "pg";
import {
  routes, sensitiveVariable, VariableNameSchema, type Input, type ResourceProject, type SecretInfo,
} from "../../../../packages/core/src/index.js";
import { hasArchiveCredential } from "../../../../packages/core/src/credential.js";
import { secretInfoColumns } from "../secrets/values.js";
import { problem } from "../services/common.js";
import { checkProjects } from "./selection.js";
import { audit, type Session } from "./manage.js";

// Team access is by durable project ID. Use the same rule for inspection
// and runtime resolution. A project secret masks any inherited variable.
const permitted = `(t.all_apps or exists (
  select from milk.variable_grants g where g.organization_id=t.organization_id and g.name=t.name and g.app_id=a.id))`;
export const inherited = `${permitted} and not exists (
  select from milk.secrets s where s.app_id=a.id and s.name=t.name)`;

export function validateVariable(name: string, value?: string, preview?: string) {
  if (!VariableNameSchema.safeParse(name).success) problem(400, "VARIABLE_NAME");
  if (value !== undefined && (sensitiveVariable.test(name)
      || [value, preview].some(v => v && hasArchiveCredential("env.json", v)))) {
    problem(400, "VARIABLE_SENSITIVE");
  }
}

export async function effectiveVariables(db: PoolClient, appId: string, owner: boolean, sources: boolean) {
  const { rows } = await db.query(`select coalesce(v.name,t.name) as name, v.name is null as shared,
      v.name is not null and t.name is not null as overrides,
      case when v.name is null then t.preview_value is not null else v.preview_value is not null end as preview,
      case when $2 then jsonb_strip_nulls(jsonb_build_object(
        'value',coalesce(v.value,t.value),'revision',v.revision,
        'previewValue',case when v.name is null then t.preview_value else v.preview_value end)) end as details
    from (select * from milk.variables where app_id=$1) v
    full join (
      select t.* from milk.apps a join milk.team_variables t on t.organization_id=a.organization_id
      where a.id=$1 and ${inherited}
    ) t on t.name=v.name order by 1`, [appId, owner]);
  return rows.map(({ name, preview, details, shared, overrides }) => ({
    name, preview, ...(details && { details }), ...(sources && shared && { shared: true }),
    ...(sources && overrides && { overrides: true }),
  }));
}

// No ciphertext or service configuration crosses the browser boundary. The
// number of queries is independent of the number of projects.
export async function resources({ db, org, actor, admin, browser }: Session) {
  if (!browser) problem(403, "FORBIDDEN");
  const args = [org, actor, admin];
  const { rows: projects } = await db.query<ResourceProject>(`
    select a.id,a.slug,a.name,a.owner_id as "ownerId",u.name as "ownerName"
    from milk.apps a join public."user" u on a.owner_id=u.id
    where a.organization_id=$1 and (a.owner_id=$2 or $3) order by a.slug`, args);
  const owned = projects.filter(p => p.ownerId === actor).map(p => p.slug);
  const { rows: secrets } = await db.query<SecretInfo & { app: string | null }>(`
    select a.slug as app,${secretInfoColumns}
    from milk.secrets s left join milk.apps a on a.id=s.app_id and a.organization_id=s.organization_id
    where s.organization_id=$1 and (a.owner_id=$2 or ($3 and s.app_id is null))
    order by a.slug nulls first,s.name`, args);
  const { rows: variables } = await db.query(`
    select a.slug as app,v.name,v.value,v.preview_value,v.revision,null::text[] as allowed
      from milk.variables v join milk.apps a on a.id=v.app_id
      where a.organization_id=$1 and a.owner_id=$2
    union all
    select null,t.name,t.value,t.preview_value,t.revision,
      case when $3 and t.all_apps then null else eligible.ids end
      from milk.team_variables t cross join lateral (
        select array(select a.id from milk.apps a where a.organization_id=t.organization_id
          and ($3 or a.owner_id=$2) and ${permitted} order by a.slug) as ids
      ) eligible
      where t.organization_id=$1 and ($3 or cardinality(eligible.ids)>0)
    order by app nulls first,name`, args);
  // Inline credentials saved before the inventory existed still have a
  // visible home. Keep their rotation in the service that owns them.
  const { rows: serviceKeys } = await db.query(`
    select i.label,a.slug as app,'api' as service from milk.integrations i
      left join milk.apps a on i.app_id=a.id where i.organization_id=$1 and i.secret_id is null
      and (a.owner_id=$2 or ($3 and i.app_id is null))
    union all select 'Resend · ' || (settings->>'from'),null,'email' from milk.team_senders
      where $3 and organization_id=$1 and secret_id is null
    union all select 'S3 · ' || (settings->>'bucket'),null,'storage' from milk.team_buckets
      where $3 and organization_id=$1 and secret_id is null
    union all select case when s.service='email' then 'Resend · ' || (s.settings->>'from')
        else 'S3 · ' || (s.settings->>'bucket') end,a.slug,s.service from milk.app_services s
      join milk.apps a on a.id=s.app_id where a.organization_id=$1 and a.owner_id=$2
        and s.secret_id is null and s.ciphertext is not null
        and not (s.settings ? 'senderId' or s.settings ? 'bucketId')
    order by app nulls first,label`, args);
  return routes.resources.output.parse({
    projects, owned, admin,
    secrets: secrets.map(({ app, updatedAt, ...secret }) => ({
      ...secret, ...(app && { app }), updatedAt: new Date(updatedAt).toISOString(),
    })),
    variables: variables.map(({ app, preview_value, allowed, ...variable }) => ({
      ...variable, ...(app ? { app } : { allowed }), ...(preview_value !== null && { previewValue: preview_value }),
    })),
    serviceKeys: serviceKeys.map(({ app, ...key }) => ({ ...key, ...(app && { app }) })),
  });
}

export async function setTeamVariable(s: Session, name: string, input: Input<"setTeamVariable">) {
  const { revision, value, previewValue, allowed } = input;
  validateVariable(name, value, previewValue);
  const ids = await checkProjects(s, allowed);
  const params = [s.org, name, value, previewValue ?? null, allowed === null];
  const change = revision ? await s.db.query(`update milk.team_variables set value=$3,preview_value=$4,
      all_apps=$5,revision=gen_random_uuid() where organization_id=$1 and name=$2 and revision=$6`, [...params, revision])
    : await s.db.query(`insert into milk.team_variables(organization_id,name,value,preview_value,all_apps)
      select $1,$2,$3,$4,$5 where (select count(*) from milk.team_variables where organization_id=$1)<64
      and not exists(select from milk.secrets where organization_id=$1 and app_id is null and name=$2)
      on conflict do nothing`, params);
  if (!change.rowCount) problem(409, revision ? "CONFIG_CHANGED" : "VARIABLE_CONFLICT");
  await s.db.query("delete from milk.variable_grants where organization_id=$1 and name=$2", [s.org, name]);
  if (ids.length) await s.db.query(`insert into milk.variable_grants(organization_id,name,app_id)
    select $1,$2,unnest($3::text[])`, [s.org, name, ids]);
  return audit(s, null, "env.set", { name, allowed: allowed === null ? null : ids });
}

export async function removeTeamVariable(s: Session, name: string, revision: string) {
  validateVariable(name);
  const change = await s.db.query(`delete from milk.team_variables
    where organization_id=$1 and name=$2 and revision=$3`, [s.org, name, revision]);
  if (!change.rowCount) problem(409, "CONFIG_CHANGED");
  return audit(s, null, "env.delete", { name });
}
