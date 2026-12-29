import type { Pool } from "pg";
import { SlugSchema, type Input } from "../../../../packages/core/src/index.js";
import { visibleColumns } from "../data/visibility.js";
import { fail } from "./access.js";
import type { RuntimeDeps } from "./index.js";

// A visitor has no Milk session, guest ticket, or workspace grants. Only
// use this scope for public assets and the read-only data path below.
export interface PublicScope {
  organizationId: string;
  appId: string;
  revisionId: string;
  environment: "production";
  actorId: "public";
  publicShare: string;
}

export async function selectPublic(pool: Pool, slug: string, expected?: {
  revisionId: string; version: number; shareId: string;
}, path: string | null = null, includeFields = false) {
  if (!SlugSchema.safeParse(slug).success) fail(404);
  const { rows: [app] } = await pool.query<{
    fields: unknown; db_schema: unknown; file: string | null;
    id: string; name: string; organization_id: string; revision_id: string;
    version: number; share_id: string; asset: string | null;
  }>(`select a.id,a.name,a.organization_id,a.revision_id,a.version,p.share_id,
        ${includeFields ? `p.fields,r.db_schema,case when r.db_schema is null then
          r.source ->> (r.manifest #>> '{services,database,schema}') end as file,` : ""}
        case when $2::text is not null then r.assets ->> $2::text end as asset
      from milk.apps a
      join milk.public_apps p on p.app_id=a.id
      join milk.revisions r on r.id=a.revision_id and r.app_id=a.id
      join milk.workspace_members w on w.organization_id=a.organization_id and w.user_id=a.owner_id
      where a.slug=$1 and a.version>0 and not w.disabled`, [slug, path]);
  if (!app || (expected && (app.share_id !== expected.shareId ||
      app.revision_id !== expected.revisionId || app.version !== expected.version))) fail(404);
  const scope: PublicScope = { organizationId: app.organization_id, appId: app.id,
    revisionId: app.revision_id, environment: "production", publicShare: app.share_id, actorId: "public" };
  return { scope, fields: includeFields ? visibleColumns(app).fields : {}, name: app.name, version: app.version, asset: app.asset };
}

// Separate allowlist. Future authenticated SDK operations stay unavailable
// here until explicitly reviewed. Do not write to the app's diagnostic log.
export async function visitorCall(deps: RuntimeDeps, scope: PublicScope,
  request: Input<"publicRuntime">["request"], signal: AbortSignal, publicFields: Record<string, string[]>) {
  switch (request.op) {
    case "auth.user":
      return { data: { id: scope.actorId, name: "Visiteur", email: "", publicFields } };
    case "services.status":
      return { data: { environment: "production", storage: "off", email: "off" } };
    case "env.get":
      return { data: null };
    case "db.watch":
      if (deps.watch) return { data: await deps.watch({ ...scope, ...request.args }, signal) };
      break;
    case "db.query":
      if (request.args.action === "select" || request.args.action === "aggregate") {
        return { data: await deps.query({ ...scope, query: request.args }) };
      }
      break;
  }
  return { error: { code: "FORBIDDEN", message: "Accès public en lecture seule." } };
}
