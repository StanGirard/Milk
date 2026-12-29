import type { PoolClient } from "pg";
import type {
  AppDetail, AppMember, AppSummary, AuditEvent, Checkout, InventoryItem, Manifest,
  RevisionSummary, Role,
} from "../../../../packages/core/src/index.js";
import { DatabaseSchemaSchema } from "../../../../packages/core/src/index.js";
import { database } from "./archive.js";
import { cover, coverFields, legacyCoverFields, type CoverFields } from "./cover.js";
import { fail } from "./errors.js";

const fields = `a.slug, a.name, a.description, a.version, coalesce(a.revision_id,a.draft_id) as "revisionId",
  a.updated_at as "updatedAt", u.name as "ownerName"`;
const activeOwner = `exists(select from milk.workspace_members m where m.organization_id=a.organization_id
  and m.user_id=a.owner_id and not m.disabled) as "ownerActive"`;
const summary = (drafts = false, visibility = 0, previews = false) => `select ${fields}, ${legacyCoverFields},
  ${visibility ? 'exists(select from milk.visitor_grants where app_id=a.id) as "public",' : ""}
  ${visibility === 2 ? 'exists(select from milk.protected_apps where app_id=a.id) as "passwordProtected",' : ""}
  ${previews ? `recent.drafts, recent.latest, r.author_id=$1 as "ownRelease",` : drafts ? `case when a.owner_id=$1 or g.role='editor' then (
    select count(*)::int from milk.open_previews d where d.app_id=a.id
  ) end as "drafts",` : ""}
  case when a.owner_id=$1 then 'owner' else coalesce(g.role, 'viewer') end as role,
  exists(select from milk.favorites f where f.app_id=a.id and f.user_id=$1) as favorite
  from milk.apps a join public."user" u on u.id=a.owner_id
  join milk.revisions r on r.app_id=a.id and r.id=coalesce(a.revision_id,a.draft_id)
  left join milk.app_members g on g.app_id=a.id and g.user_id=$1
  ${previews ? `left join lateral (
    select count(*) over()::int as drafts, json_build_object('revisionId',d.id,'createdAt',v.created_at,'own',v.author_id=$1) as latest
    from milk.open_previews d join milk.revisions v on v.app_id=d.app_id and v.id=d.id
    where d.app_id=a.id and (a.owner_id=$1 or g.role='editor')
    order by v.created_at desc, d.id limit 1
  ) recent on true` : ""}
  where a.organization_id=$2 and (a.owner_id=$1 or g.role is not null or a.organization_access)`;

export async function inventory(client: PoolClient, organizationId: string) {
  const { rows } = await client.query<InventoryItem & { ownerActive: boolean }>(`select ${fields}, ${activeOwner}
    from milk.apps a join public."user" u on u.id=a.owner_id where a.organization_id=$1 order by a.slug`, [organizationId]);
  return { apps: rows.map(({ ownerActive, ...app }): InventoryItem => ownerActive ? app : { ...app, ownerDisabled: true }) };
}

type SummaryRow = AppSummary & CoverFields & { checked: boolean | null; drafts?: number | null; latest?: AppSummary["latestDraft"] | null };

function summarize({ png, webp, checked, drafts, latest, ...app }: SummaryRow): AppSummary {
  if (drafts) app.draftCount = drafts;
  if (latest) app.latestDraft = { ...latest, createdAt: new Date(latest.createdAt).toISOString() };
  return (checked ?? cover({ png, webp })) ? { ...app, hasCover: true } : app;
}

export async function catalog(client: PoolClient, actor: string, organizationId: string, drafts = false, legacy = false, visibility = 0, previews = false) {
  const { rows } = await client.query<SummaryRow>(summary(drafts, visibility, previews) + (legacy ? " and a.version>0" : "") +
    " order by favorite desc, a.slug", [actor, organizationId]);
  return { apps: rows.map(summarize) };
}

export function hidden(): never {
  fail(404, "NOT_FOUND", "App or revision not found");
}

export function authorize(role: Role, required: "owner" | "editor") {
  if (role !== "owner" && role !== required) fail(403, "FORBIDDEN", "Insufficient app permissions");
}

export type App = {
  organization_id: string;
  organization_access: boolean;
  id: string; slug: string; owner_id: string; version: number; revision_id: string;
};
export type Access = App & { role: Role };

type AppLock = boolean | "noKey";

export async function locate(client: PoolClient, organizationId: string, slug: string, write: AppLock = false): Promise<App> {
  const { rows: [app] } = await client.query<App>(`select id, slug, owner_id, version, coalesce(revision_id,draft_id) as revision_id,
    organization_id, organization_access from milk.apps where slug=$1 and organization_id=$2
    for ${write === "noKey" ? "no key update" : write ? "update" : "share"}`, [slug, organizationId]);
  return app ?? hidden();
}

// Lock both sources of authority through the last read/write, including concurrent downgrades.
export async function access(client: PoolClient, actor: string, organizationId: string,
  slug: string, write: AppLock = false): Promise<Access> {
  const app = await locate(client, organizationId, slug, write);
  if (app.owner_id === actor) return { ...app, role: "owner" };
  const { rows: [grant] } = await client.query<{ role: Role }>(
    "select role from milk.app_members where app_id=$1 and user_id=$2 for share", [app.id, actor]);
  if (!grant && !app.organization_access) hidden();
  return { ...app, role: grant?.role ?? "viewer" };
}

// Map active members to their administrator flag. The lock holds off a concurrent
// demotion or deactivation until the caller commits.
export async function activeMembers(client: PoolClient, organizationId: string, ids: string[]) {
  const { rows } = await client.query<{ id: string; admin: boolean }>(`select user_id as id, is_admin as admin
    from milk.workspace_members where organization_id=$1 and user_id=any($2) and not disabled
    order by user_id for share`, [organizationId, ids]);
  return new Map(rows.map(row => [row.id, row.admin]));
}

// An administrator stands in for the owner only while nobody else can.
export async function standsIn(client: PoolClient, app: App, actor: string) {
  const active = await activeMembers(client, app.organization_id, [app.owner_id, actor]);
  return !active.has(app.owner_id) && active.get(actor) === true;
}

export async function liveCover(client: PoolClient, app: Access, revision: string) {
  if (app.revision_id !== revision) hidden();
  const { rows: [fields] } = await client.query<CoverFields>(
    `select ${coverFields} from milk.revisions r where r.app_id=$1 and r.id=$2`, [app.id, revision]);
  return cover(fields) ?? hidden();
}

export async function favorite(client: PoolClient, app: Access, actor: string, enabled: boolean) {
  await client.query(enabled
    ? "insert into milk.favorites(app_id,user_id) values ($1,$2) on conflict do nothing"
    : "delete from milk.favorites where app_id=$1 and user_id=$2", [app.id, actor]);
  return { ok: true } as const;
}

export async function audit(client: PoolClient, app: Access) {
  authorize(app.role, "owner");
  const { rows } = await client.query<AuditEvent>(`select id, actor_id as "actorId", action, details,
    created_at as "createdAt" from milk.audit where app_id=$1 order by created_at desc, id`, [app.id]);
  return { events: rows };
}

export async function live(client: PoolClient, app: Access) {
  const { rows: [revision] } = await client.query<Pick<Checkout, "manifest" | "source">>(
    "select manifest, source from milk.revisions where app_id=$1 and id=$2", [app.id, app.revision_id]);
  return revision;
}

export async function checkout(client: PoolClient, app: Access): Promise<Checkout> {
  authorize(app.role, "editor");
  return { ...await live(client, app), revisionId: app.revision_id, version: app.version };
}

// A copied preview URL names an immutable proposal, including when several
// proposals coexist before the first publication. Never fall back to live.
export async function checkoutDraft(client: PoolClient, app: Access, revisionId: string) {
  authorize(app.role, "editor");
  const { rows: [revision] } = await client.query<Pick<Checkout, "manifest" | "source">>(`
    select manifest,source from milk.revisions r where app_id=$1 and id=$2 and base_version=$3
      and exists(select from milk.open_previews p where p.id=r.id)`,
  [app.id, revisionId, app.version]);
  if (!revision) hidden();
  return { ...revision, version: app.version, baseRevisionId: app.revision_id, revisionId };
}

export type ConnectionStatusReader = (
  actor: string, manifest: Manifest, client: PoolClient, organizationId: string,
) => Promise<AppDetail["connections"]>;

// Standalone publishers without a connection service only know about stored rows.
const storedConnections: ConnectionStatusReader = async (actor, manifest, client, organizationId) => {
  const { rows } = await client.query<{ connector: string }>(
    "select connector from milk.user_connections where user_id=$1 and organization_id=$2", [actor, organizationId]);
  const connected = new Set(rows.map(row => row.connector));
  return Object.entries(manifest.connections ?? {}).map(([alias, { connector, allow }]) => ({
    alias, connector, allow, status: connected.has(connector) ? "ready" : "disconnected",
  }));
};

export async function detail(
  client: PoolClient, app: Access, actor: string, status: ConnectionStatusReader = storedConnections, visibility = 0,
): Promise<AppDetail> {
  const { rows: [info] } = await client.query<SummaryRow>(summary(false, visibility) + " and a.id=$3",
    [actor, app.organization_id, app.id]);
  const { rows: [current] } = await client.query<{ manifest: Manifest; ready: boolean; db_schema: unknown }>(
    `select r.manifest, r.db_schema, exists(select from milk.environments e where e.app_id=r.app_id
      and e.environment=case when $3 then 'preview' else 'production' end and e.revision_id=r.id) as ready
      from milk.revisions r where r.app_id=$1 and r.id=$2`, [app.id, app.revision_id, app.version === 0]);
  const result: AppDetail = {
    ...summarize(info), members: [], revisions: [], tables: [],
    database: current.manifest.services?.database ? (current.ready ? "ready" : "error") : "disabled",
    connections: await status(actor, current.manifest, client, app.organization_id),
  };
  if (await standsIn(client, app, actor)) result.ownerDisabled = true;
  if (app.role === "viewer") return result;
  if (current.manifest.services?.database) {
    const schema = current.db_schema ? DatabaseSchemaSchema.parse(current.db_schema)
      : database(current.manifest, (await live(client, app)).source)!.schema;
    result.tables = Object.keys(schema.tables);
  }
  if (app.role === "owner") {
    result.members = (await client.query<AppMember>(`select u.id, u.name, u.email,
      case when u.id=$2 then 'owner' else g.role end as role from public."user" u
      join milk.workspace_members w on w.user_id=u.id and w.organization_id=$3 and not w.disabled
      left join milk.app_members g on g.user_id=u.id and g.app_id=$1
      where u.id=$2 or g.role is not null order by u.name, u.id`, [app.id, app.owner_id, app.organization_id])).rows;
  }
  result.revisions = (await client.query<RevisionSummary>(`select r.id, r.created_at as "createdAt",
    u.name as "authorName", r.base_version as "baseVersion", r.changes,
    not exists(select from milk.activations a where a.app_id=r.app_id and a.revision_id=r.id) as preview
    from milk.revisions r join public."user" u on r.author_id=u.id
    where r.app_id=$1 and not exists(select from milk.dismissals d where d.revision_id=r.id) order by r.created_at desc, r.id`, [app.id])).rows;
  return result;
}
