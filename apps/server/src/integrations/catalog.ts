import type { PoolClient } from "pg";
import { signature } from "../../../../packages/core/src/actions.js";
import type { ApprovedTool } from "../connections/contracts.js";
import {
  ApiCatalogSchema, AppConfigSchema, IntegrationSchema, providerOf, providers,
  type ApiCatalog, type AppConfig, type IntegrationInfo, type ProviderId,
} from "../../../../packages/core/src/index.js";
import type { Access } from "../publisher/catalog.js";
import type { ServiceContext } from "../services/common.js";
import { visible } from "../services/sharing.js";
import { secretList } from "../secrets/values.js";
import type { Binding } from "./binding.js";

// Include the published version and all still-publishable proposals. No
// separate approval queue to synchronize when drafts are replaced or expire.
const requested = `array(
  select distinct action from milk.revisions r,
    lateral jsonb_array_elements_text(r.manifest#>'{services,api}') as actions(action)
  where r.app_id=a.id and (r.id=a.revision_id or (exists(select from milk.open_previews p where p.id=r.id))) order by action)`;

type Row = Pick<Binding, "id" | "label" | "definition" | "app_id" | "enabled" | "revision" | "secret_id"> & {
  updated_at: Date; allowed: string[];
};

// Only metadata crosses this boundary. In particular no query here selects
// ciphertext, and grants for other apps are only loaded by management().
async function list(ctx: ServiceContext, db: PoolClient, org: string, appId?: string) {
  const { rows } = await db.query<Row>(`select id,label,definition,app_id,enabled,revision,secret_id,updated_at,
    array(select name from milk.api_grants g where g.integration_id=i.id and g.app_id=$2) as allowed
    from milk.integrations i where organization_id=$1 and (app_id is null or app_id=$2)
    order by label,id`, [org, appId ?? null]);
  const actions: AppConfig["actions"] = [];
  const schemas = new Map<string, Map<string, ApprovedTool>>();
  for (const row of rows) {
    const definition = IntegrationSchema.parse(row.definition);
    let enabled = row.enabled;
    let fields = new Map<string, ApprovedTool>();
    if (definition.kind === "mcp") {
      const key = definition.connector;
      if (!schemas.has(key)) {
        const connector = await ctx.mcp?.(org, key, db).catch(() => undefined);
        schemas.set(key, new Map(connector?.tools.map(tool => [
          tool.name, tool,
        ])));
      }
      fields = schemas.get(key)!;
      if (definition.actions.some(a => !fields.has(a.tool))) enabled = false;
    }
    for (const action of definition.actions) {
      actions.push({
        provider: providerOf(definition), title: action.title, label: row.label,
        ...signature(definition, action, action.method === "MCP" ? fields.get(action.tool)?.inputSchema : undefined),
        source: row.app_id ? "app" : "team", authorized: row.allowed.includes(action.name), enabled,
      });
    }
  }
  return { rows, actions };
}

async function management(db: PoolClient, rows: Row[]): Promise<IntegrationInfo[]> {
  if (!rows.length) return [];
  const ids = rows.map(r => r.id);
  const { rows: grants } = await db.query<{ id: string; appId: string; allow: string[] }>(`
    select integration_id as id,app_id as "appId",array_agg(name order by name) as allow
    from milk.api_grants where integration_id=any($1) group by integration_id,app_id order by app_id`, [ids]);
  const { rows: counts } = await db.query<{ id: string; calls: number; failures: number; uncertain: number }>(`
    select integration_id as id,count(*)::int as calls,count(*) filter (where not success)::int as failures,
      count(*) filter (where outcome='unknown')::int as uncertain
    from milk.api_events where integration_id=any($1) and created_at>=now()-interval '24 hours'
    group by integration_id`, [ids]);
  return rows.map(({ id, label, definition, enabled, revision, secret_id, updated_at }) => {
    const count = counts.find(c => c.id === id);
    return {
      id, label, definition, enabled, revision, ...(secret_id && { secretId: secret_id }), updatedAt: updated_at.toISOString(),
      grants: grants.filter(g => g.id === id).map(({ appId, allow }) => ({ appId, allow })),
      calls: count?.calls ?? 0, failures: count?.failures ?? 0, uncertain: count?.uncertain ?? 0,
    };
  });
}

export async function catalog(ctx: ServiceContext, db: PoolClient, org: string, admin: boolean, actor?: string) {
  const { rows, actions } = await list(ctx, db, org);
  const { rows: [totals] } = await db.query<{ resend: number; s3: number }>(`
    select (select count(*)::int from milk.team_senders t where organization_id=$1 and ($2 or ${visible("sender", "$3")})) as resend,
      (select count(*)::int from milk.team_buckets t where organization_id=$1 and ($2 or ${visible("bucket", "$3")})) as s3`, [org, admin, actor ?? null]);
  const result: ApiCatalog = {
    actions: actions.map(({ source, authorized, ...action }) => action),
    providers: (Object.keys(providers) as ProviderId[]).map(id => ({
      id, ...providers[id], scopes: ["organization", "app"],
      available: id === "resend" || id === "s3" ? totals[id] :
        rows.filter(row => row.enabled && providerOf(row.definition) === id && row.definition.actions.length).length,
    })),
  };
  if (actor) {
    const { rows: projects } = await db.query(`select slug,name from milk.apps
      where organization_id=$1 and owner_id=$2 order by slug`, [org, actor]);
    result.projects = projects;
  }
  if (admin) {
    const { rows: apps } = await db.query(`select a.id,a.slug,a.name,u.name as "ownerName",
      a.organization_access as organization, ${requested} as requested,
      array(select jsonb_build_object('revisionId', r.id, 'live', r.id is not distinct from a.revision_id,
          'names', r.manifest#>'{services,api}') from milk.revisions r where r.app_id=a.id
        and (r.id=a.revision_id or exists(select from milk.open_previews p where p.id=r.id))
        and jsonb_array_length(r.manifest#>'{services,api}') > 0 order by r.created_at desc, r.id) as requests,
      (select count(*)::int from milk.workspace_members w where w.organization_id=a.organization_id and not w.disabled
        and (a.organization_access or a.owner_id=w.user_id or exists
        (select from milk.app_members m where m.user_id=w.user_id and m.app_id=a.id))) as audience
      from milk.apps a join public."user" u on a.owner_id=u.id where a.organization_id=$1 order by a.slug`, [org]);
    result.management = { apps, secrets: await secretList(db, org, null), integrations: await management(db, rows) };
  }
  return ApiCatalogSchema.parse(result);
}

export async function appConfig(ctx: ServiceContext, db: PoolClient, app: Access, owner: boolean) {
  const { rows, actions } = await list(ctx, db, app.organization_id, app.id);
  const { rows: [appState] } = await db.query(`select coalesce(r.manifest#>'{services,api}','[]') as declared,
    ${requested} as requested from milk.apps a left join milk.revisions r on r.app_id=a.id and r.id=a.revision_id
    where a.id=$1`, [app.id]);
  const { rows: variables } = await db.query(`select name, preview_value is not null as preview,
    case when $2 then jsonb_strip_nulls(jsonb_build_object('value',value,'previewValue',preview_value,'revision',revision))
      end as details from milk.variables where app_id=$1 order by name`, [app.id, owner]);
  return AppConfigSchema.parse({
    ...appState, actions, variables: variables.map(({ name, preview, details }) => ({ name, preview, ...(details && { details }) })),
    ...(owner && { secrets: await secretList(db, app.organization_id, app.id), integrations: await management(db, rows.filter(r => r.app_id === app.id)) }),
  });
}
