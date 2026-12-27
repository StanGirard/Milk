import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Pool } from "pg";
import { ManifestSchema, SlugSchema, type Role } from "../../../../packages/core/src/index.js";
import { MetadataStore } from "../base/index.js";

export type Scope = {
  organizationId?: string;
  appId: string;
  revisionId: string;
  actorId: string;
  environment: "production" | "preview";
};

const messages = {
  400: ["INVALID_REQUEST", "Requête invalide."],
  403: ["FORBIDDEN", "Accès refusé."],
  404: ["NOT_FOUND", "Ressource introuvable."],
  409: ["STALE_REVISION", "Rechargez l’application."],
  503: ["UNAVAILABLE", "Service indisponible."],
} as const;

export function fail(status: keyof typeof messages): never {
  const [code, message] = messages[status];
  const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
  throw new HTTPException(status, { res: Response.json({ error: { code, message } }, { status, headers }) });
}

type Selection = {
  appId: string;
  revisionId: string;
  version: number;
  live: boolean;
  preview: boolean;
  role: Role;
  manifest: unknown;
  asset: string | null;
};

// One snapshot for all access decisions. Never fetch the source tree, even
// for editors. A null revision selects live for the Studio inspector.
export async function selectRevision(pool: Pool, slug: string, actorId: string,
  organizationId: string, revisionId: string | null, path: string | null = null) {
  if (!SlugSchema.safeParse(slug).success || revisionId?.includes("\0")) fail(400);
  const row = await new MetadataStore(pool).transaction(async client => {
    const result = await client.query<Selection>(`
      SELECT a.id AS "appId", r.id AS "revisionId", a.version,
             a.revision_id = r.id AS live,
             r.base_version = a.version AND NOT EXISTS (
               SELECT FROM milk.activations h WHERE h.app_id = a.id AND h.revision_id = r.id
             ) AS preview,
             CASE WHEN a.owner_id = w.user_id THEN 'owner' ELSE coalesce(m.role, 'viewer') END AS role,
             r.manifest, CASE WHEN $4::text IS NOT NULL THEN r.assets ->> $4::text END AS asset
        FROM milk.apps a
        JOIN milk.workspace_members w ON w.organization_id = a.organization_id AND w.user_id = $2 AND NOT w.disabled
        LEFT JOIN milk.app_members m ON m.app_id = a.id AND m.user_id = w.user_id
        JOIN milk.revisions r ON r.app_id = a.id AND r.id = coalesce($3, a.revision_id)
       WHERE a.slug = $1 AND a.organization_id = $5
         AND (a.owner_id = w.user_id OR m.role IS NOT NULL OR a.organization_access)
       FOR SHARE OF a, w`, [slug, actorId, revisionId, path, organizationId]);
    return result.rows[0];
  });
  if (!row) fail(404);
  if (!row.live && row.role === "viewer") fail(403);
  if (!row.live && !row.preview) fail(409);
  const manifest = ManifestSchema.safeParse(row.manifest);
  if (!manifest.success || manifest.data.app !== slug) fail(503);
  const scope: Scope = {
    // Keep the v1 dependency request shape for the default workspace.
    ...(organizationId === "default" ? {} : { organizationId }),
    appId: row.appId, revisionId: row.revisionId, actorId,
    environment: row.live ? "production" : "preview",
  };
  return { scope, version: row.version, role: row.role, manifest: manifest.data, asset: row.asset };
}

export function checkPlayer(c: Context, selection: Awaited<ReturnType<typeof selectRevision>>) {
  // Only compare against the actor already authenticated and authorized by the gateway.
  const actor = c.req.header("X-Milk-Actor");
  const version = c.req.header("X-Milk-Version");
  const environment = c.req.header("X-Milk-Environment");
  if ((actor !== undefined && actor !== selection.scope.actorId) ||
      (version !== undefined && version !== String(selection.version)) ||
      (environment !== undefined && environment !== selection.scope.environment)) fail(409);
}
