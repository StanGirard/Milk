import type { Context, Hono } from "hono";
import type { PoolClient } from "pg";
import {
  AppExchangeCatalogSchema, AppExportsSchema, exportIssue, routes,
  type Actor, type AppExchangeCatalog, type AppExchangeProject, type GrantExchange,
} from "../../../../packages/core/src/index.js";
import { body, param, requireBrowser } from "../auth/http.js";
import { MetadataStore } from "../base/index.js";
import { definition } from "../data/validation.js";
import { access, activeMembers, authorize, hidden, type Access } from "../publisher/catalog.js";
import { fail } from "../publisher/errors.js";
import { organization } from "../runtime/organization.js";
import type { ServiceContext } from "../services/common.js";
import { inputs, offered, recipe, type Grant } from "./contracts.js";

const projectFields = `a.id,a.slug,a.name,a.owner_id as "ownerId",u.name as "ownerName"`;
const owner = `join public."user" u on u.id=a.owner_id`;
async function catalog(db: PoolClient, app: Access, actor: string, manage: boolean) {
  const org = app.organization_id;
  const { rows: [current] } = await db.query<AppExchangeProject & { operations: unknown }>(
    `select ${projectFields},r.manifest#>'{services,exports}' as operations from milk.apps a ${owner}
      left join milk.revisions r on r.app_id=a.id and r.id=a.revision_id where a.id=$1`, [app.id]);
  const { operations, ...project } = current;
  // A project owner can pick a project they know or paste a pairing code
  // shared out of band. Do not enumerate private apps in the organization.
  const projects = manage ? (await db.query<AppExchangeProject>(
    `select ${projectFields} from milk.apps a ${owner} join milk.workspace_members w
       on w.organization_id=a.organization_id and w.user_id=a.owner_id and not w.disabled
     where a.organization_id=$1 and a.id<>$2 and (a.owner_id=$3 or a.organization_access or
       exists(select from milk.app_members m where m.app_id=a.id and m.user_id=$3)) order by a.slug`,
    [org, app.id, actor])).rows : [];
  const { rows } = await db.query<Grant & { peer: AppExchangeProject }>(
    `select g.*,jsonb_build_object('id',a.id,'slug',a.slug,'name',a.name,
        'ownerId',a.owner_id,'ownerName',u.name) as peer
      from milk.app_exchanges g join milk.apps a on a.id=case when g.source_id=$2 then g.target_id else g.source_id end
      ${owner} join milk.workspace_members w on w.organization_id=a.organization_id and w.user_id=a.owner_id
      where g.organization_id=$1 and ((g.target_id=$2 and not w.disabled) or ($3 and g.source_id=$2))
      order by a.slug,g.operation`, [org, app.id, manage]);
  type Event = AppExchangeCatalog["events"][number];
  const events = manage ? (await db.query<Omit<Event, "createdAt"> & { at: Date }>(
    `select e.operation,a.slug as peer,case when e.source_id=$1 then 'in' else 'out' end as direction,
        e.mode,e.created_at as at,e.status
      from milk.exchange_events e join milk.apps a on a.id=case when e.source_id=$1 then e.target_id else e.source_id end
      where e.organization_id=$2 and (e.source_id=$1 or e.target_id=$1)
      order by e.created_at desc limit 40`, [app.id, org])).rows.map(({ at, ...row }) =>
      ({ ...row, createdAt: at.toISOString() })) : [];
  return AppExchangeCatalogSchema.parse({
    project, revisionId: app.revision_id, version: app.version, projects, exports: operations ?? {},
    grants: rows.filter(g => g.source_id === app.id).map(g =>
      ({ project: g.peer, definition: offered(g), revision: g.revision })),
    offers: rows.filter(g => g.target_id === app.id).map(g => ({ project: g.peer, definition: offered(g) })),
    events,
  });
}

function conflict(): never {
  fail(409, "CONFIG_CHANGED", "Refresh both projects before changing access.");
}

async function grant(db: PoolClient, app: Access, actor: string, request: GrantExchange) {
  const { revisionId, version, operation, target, interactive, scheduled, revision } = request;
  if (app.revision_id !== revisionId || app.version !== version) conflict();
  if (target.id === app.id) fail(400, "INVALID_TARGET", "Choose another project.");
  const { rows: [other] } = await db.query<{ owner_id: string; slug: string }>(
    "select owner_id,slug from milk.apps where id=$1 and organization_id=$2 for share", [target.id, app.organization_id]);
  if (!other) hidden();
  if (other.owner_id !== target.ownerId) conflict();
  // One revision per pair and operation. Changing another project's access
  // must neither invalidate this decision nor interrupt its calls.
  const { rows: [prior] } = await db.query<Grant>(`select * from milk.app_exchanges
    where source_id=$1 and target_id=$2 and operation=$3 for update`, [app.id, target.id, operation]);
  if (prior?.revision !== revision) conflict();
  if (interactive || scheduled) {
    if (!(await activeMembers(db, app.organization_id, [other.owner_id])).has(other.owner_id)) conflict();
    const { rows: [live] } = await db.query(`select manifest#>'{services,exports}' as operations,db_schema
      from milk.revisions where app_id=$1 and id=$2`, [app.id, revisionId]);
    const operations = AppExportsSchema.parse(live?.operations ?? {});
    if (!Object.hasOwn(operations, operation) || !live?.db_schema) conflict();
    const action = operations[operation];
    const schema = definition(live.db_schema);
    if (exportIssue(action, schema)) fail(400, "INVALID_EXPORT", "Check the shared operation.");
    if (scheduled && action.type !== "metric") fail(400, "APP_MODE", "Commands cannot run on a schedule.");
    if (prior) {
      await db.query(`update milk.app_exchanges set interactive=$2,scheduled=$3,revision=gen_random_uuid()
        where id=$1`, [prior.id, interactive, scheduled]);
    } else {
      const result = await db.query(`insert into milk.app_exchanges
          (organization_id,source_id,target_id,operation,recipe,inputs,interactive,scheduled)
        values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing`,
      [app.organization_id, app.id, target.id, operation, recipe(action), inputs(action, schema), interactive, scheduled]);
      if (!result.rowCount) conflict();
    }
  } else {
    if (!prior) conflict();
    await db.query("delete from milk.app_exchanges where id=$1", [prior.id]);
  }
  if (prior?.scheduled && !scheduled) {
    await db.query(`update milk.jobs set enabled=false,next_run=null where app_id=$1 and exchange_id=$2`,
      [target.id, prior.id]);
  }
  await db.query(`insert into milk.audit(actor_id,app_id,action,details)
    values ($1,$2,'exchange.grant',$3),($1,$4,'exchange.access',$5)`,
  [actor, app.id, { operation, peer: other.slug, interactive, scheduled },
    target.id, { operation, peer: app.slug, interactive, scheduled }]);
  return { ok: true } as const;
}

export function registerExchanges(app: Hono, ctx: ServiceContext, deps: {
  publicOrigin: string; requireActor(c: Context): Promise<Actor>;
}) {
  const store = new MetadataStore(ctx.pool);
  async function handle(c: Context, write: boolean) {
    c.header("Cache-Control", "private, no-store");
    if (write) requireBrowser(c, deps.publicOrigin);
    const actor = (await deps.requireActor(c)).id;
    const org = organization(c);
    const slug = param(c, "slug");
    const request = write ? await body(c, routes.grantExchange.input) : undefined;
    return c.json(await store.transaction(async db => {
      if (!(await activeMembers(db, org, [actor])).has(actor)) hidden();
      const project = await access(db, actor, org, slug);
      authorize(project.role, write ? "owner" : "editor");
      if (request) return grant(db, project, actor, request);
      return catalog(db, project, actor, project.role === "owner" && c.req.header("Authorization") === undefined);
    }));
  }
  app.get(routes.exchanges.path, c => handle(c, false));
  app.put(routes.grantExchange.path, c => handle(c, true));
}
