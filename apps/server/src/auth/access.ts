import type { Pool } from "pg";
import type { Input, Role, WorkspaceMember } from "../../../../packages/core/src/index.js";
import { MetadataStore } from "../base/index.js";
import { fail } from "./http.js";

export type Membership = WorkspaceMember & { organizationId: string };

// A null selection is a legacy or newly issued session. An explicit selection
// must never silently fall through to another organization.
export const selectedOrganization = `coalesce(s.organization_id, (
  SELECT organization_id FROM milk.workspace_members
   WHERE user_id = s."userId" AND NOT disabled ORDER BY created_at, organization_id LIMIT 1
))`;

export async function activeMember(pool: Pool, credential: { sessionId: string } | { tokenHash: string }) {
  const browser = "sessionId" in credential;
  const source = browser
    ? `public."session" s JOIN milk.workspace_members m
         ON m.user_id = s."userId" AND m.organization_id = ${selectedOrganization}
       WHERE s.id = $1 AND s."expiresAt" > now()`
    : `milk.cli_tokens t JOIN milk.workspace_members m USING (organization_id, user_id)
       WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND t.expires_at > now()`;
  const { rows } = await pool.query<Membership>(`
    SELECT u.id, u.name, u.email, active.is_admin AS "isAdmin", active.disabled,
           active.organization_id AS "organizationId"
      FROM (SELECT m.* FROM ${source} AND NOT m.disabled) active
      JOIN public."user" u ON u.id = active.user_id`, [browser ? credential.sessionId : credential.tokenHash]);
  return rows[0] ?? null;
}

// Only legacy callers with an unambiguous v1 membership may omit scope.
export async function lookupRole(pool: Pool, slug: string, userId: string, organization?: string): Promise<Role | null> {
  const { rows } = await pool.query<{ role: Role | null }>(`
    SELECT CASE WHEN a.owner_id = m.user_id THEN 'owner'
                WHEN g.role IS NOT NULL THEN g.role
                WHEN a.organization_access THEN 'viewer' END AS role
      FROM milk.apps a
      JOIN milk.workspace_members m ON m.organization_id = a.organization_id AND m.user_id = $2 AND NOT m.disabled
      LEFT JOIN milk.app_members g ON g.app_id = a.id AND g.user_id = m.user_id
     WHERE a.slug = $1 AND a.organization_id = coalesce($3, 'default')
       AND ($3 IS NOT NULL OR NOT EXISTS (
         SELECT 1 FROM milk.workspace_members WHERE user_id = $2 AND organization_id <> 'default'
       ))`, [slug, userId, organization]);
  return rows[0]?.role ?? null;
}

export async function listMembers(pool: Pool, actor: Membership) {
  if (!actor.isAdmin) {
    const owned = await pool.query("SELECT 1 FROM milk.apps WHERE owner_id = $1 AND organization_id = $2 LIMIT 1",
      [actor.id, actor.organizationId]);
    if (!owned.rowCount) fail(403);
  }
  const { rows } = await pool.query<WorkspaceMember>(`
    SELECT u.id, u.name, u.email, m.is_admin AS "isAdmin", m.disabled
      FROM milk.workspace_members m JOIN public."user" u ON u.id = m.user_id
     WHERE m.organization_id = $2 AND ($1 OR NOT m.disabled) ORDER BY u.name, u.id`, [actor.isAdmin, actor.organizationId]);
  return rows;
}

export async function setMember(pool: Pool, organization: string, admin: string, target: string, input: Input<"setMember">) {
  await new MetadataStore(pool).transaction(async client => {
    // Serialize the permission recheck and last-admin invariant across replicas.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('milk.admin'), hashtext($1))", [organization]);
    const admins = await client.query<{ user_id: string }>(
      "SELECT user_id FROM milk.workspace_members WHERE organization_id = $1 AND is_admin AND NOT disabled", [organization]);
    if (!admins.rows.some(row => row.user_id === admin)) fail(403);
    if (admin === target && admins.rowCount === 1 && (input.disabled || input.isAdmin === false)) {
      fail(409);
    }
    const member = await client.query(`
      SELECT 1 FROM milk.workspace_members WHERE user_id = $1 AND organization_id = $2 FOR UPDATE`,
      [target, organization]);
    if (!member.rowCount) fail(404);
    if (input.disabled) {
      // Like a transfer, disabling the publisher requires fresh consent before
      // any public page can be re-opened, even after reactivation.
      await client.query(`delete from milk.public_apps p using milk.apps a
        where a.id=p.app_id and a.owner_id=$1 and a.organization_id=$2`, [target, organization]);
      await client.query(`delete from milk.protected_apps p using milk.apps a
        where a.id=p.app_id and a.owner_id=$1 and a.organization_id=$2`, [target, organization]);
      // Resolve null sessions while the target membership is still active.
      await client.query(`DELETE FROM public."session" s WHERE s."userId" = $1 AND ${selectedOrganization} = $2`,
        [target, organization]);
      await client.query(`
        UPDATE milk.cli_tokens SET revoked_at = now()
         WHERE user_id = $1 AND organization_id = $2 AND revoked_at IS NULL`, [target, organization]);
      // Otherwise a link they kept lets them back in under another address.
      await client.query(`
        UPDATE milk.invites SET expires_at = clock_timestamp() WHERE created_by = $1 AND organization_id = $2
           AND used_at IS NULL AND expires_at > clock_timestamp()`, [target, organization]);
    }
    await client.query(`
      UPDATE milk.workspace_members SET is_admin = coalesce($2, is_admin),
             disabled = coalesce($3, disabled) WHERE user_id = $1 AND organization_id = $4`,
      [target, input.isAdmin, input.disabled, organization]);
  });
}

export async function share(pool: Pool, organization: string, actor: string, slug: string, target: string,
  role: Input<"grant">["role"] | null) {
  if (actor === target) fail(403);
  await new MetadataStore(pool).transaction(async client => {
    const app = await client.query<{ id: string, owner_id: string, version: number }>(
      `SELECT a.id, a.owner_id, a.version FROM milk.apps a
         JOIN milk.workspace_members m ON m.organization_id = a.organization_id AND m.user_id = $3
        WHERE a.slug = $1 AND a.organization_id = $2 AND NOT m.disabled
        FOR UPDATE OF a FOR SHARE OF m`, [slug, organization, actor]);
    if (!app.rowCount) fail(404);
    const { id, owner_id } = app.rows[0];
    if (owner_id !== actor) fail(403);
    if (role === "viewer" && app.rows[0].version === 0) fail(409);

    if (role) {
      const member = await client.query(`
        SELECT 1 FROM milk.workspace_members WHERE user_id = $1 AND organization_id = $2 AND NOT disabled FOR SHARE`,
        [target, organization]);
      if (!member.rowCount) fail(404);
      await client.query(`
        INSERT INTO milk.app_members(app_id, user_id, role) VALUES ($1, $2, $3)
        ON CONFLICT (app_id, user_id) DO UPDATE SET role = excluded.role`, [id, target, role]);
    } else {
      const removed = await client.query(
        "DELETE FROM milk.app_members WHERE app_id = $1 AND user_id = $2", [id, target]);
      if (!removed.rowCount) fail(404);
    }
    await client.query(`
      INSERT INTO milk.audit(actor_id, app_id, action, details) VALUES ($1, $2, $3, $4)`,
      [actor, id, role ? "member.grant" : "member.remove", { userId: target, role }]);
  });
}
