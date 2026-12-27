import type { Pool } from "pg";
import type { Input, Role, WorkspaceMember } from "../../../../packages/core/src/index.js";
import { MetadataStore } from "../base/index.js";
import { fail } from "./http.js";

export async function activeMember(pool: Pool, id: string) {
  const { rows } = await pool.query<WorkspaceMember>(`
    SELECT u.id, u.name, u.email, m.is_admin AS "isAdmin", m.disabled
      FROM milk.workspace_members m JOIN public."user" u ON u.id = m.user_id
     WHERE m.user_id = $1 AND NOT m.disabled`, [id]);
  return rows[0] ?? null;
}

export async function lookupRole(pool: Pool, slug: string, userId: string): Promise<Role | null> {
  const { rows } = await pool.query<{ role: Role | null }>(`
    SELECT CASE WHEN a.owner_id = m.user_id THEN 'owner' ELSE g.role END AS role
      FROM milk.apps a
      JOIN milk.workspace_members m ON m.user_id = $2 AND NOT m.disabled
      LEFT JOIN milk.app_members g ON g.app_id = a.id AND g.user_id = m.user_id
     WHERE a.slug = $1`, [slug, userId]);
  return rows[0]?.role ?? null;
}

export async function listMembers(pool: Pool, actor: WorkspaceMember) {
  if (!actor.isAdmin) {
    const owned = await pool.query("SELECT 1 FROM milk.apps WHERE owner_id = $1 LIMIT 1", [actor.id]);
    if (!owned.rowCount) fail(403);
  }
  const { rows } = await pool.query<WorkspaceMember>(`
    SELECT u.id, u.name, u.email, m.is_admin AS "isAdmin", m.disabled
      FROM milk.workspace_members m JOIN public."user" u ON u.id = m.user_id
     WHERE $1 OR NOT m.disabled ORDER BY u.name, u.id`, [actor.isAdmin]);
  return rows;
}

export async function setMember(pool: Pool, admin: string, target: string, input: Input<"setMember">) {
  await new MetadataStore(pool).transaction(async client => {
    // Serialize the permission recheck and last-admin invariant across replicas.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('milk.admin'), 1)");
    const admins = await client.query<{ user_id: string }>(
      "SELECT user_id FROM milk.workspace_members WHERE is_admin AND NOT disabled");
    if (!admins.rows.some(row => row.user_id === admin)) fail(403);
    if (admin === target && admins.rowCount === 1 && (input.disabled || input.isAdmin === false)) {
      fail(409);
    }
    const update = await client.query(`
      UPDATE milk.workspace_members SET is_admin = coalesce($2, is_admin),
             disabled = coalesce($3, disabled) WHERE user_id = $1`,
      [target, input.isAdmin, input.disabled]);
    if (!update.rowCount) fail(404);
    if (input.disabled) {
      await client.query('DELETE FROM public."session" WHERE "userId" = $1', [target]);
      await client.query(`
        UPDATE milk.cli_tokens SET revoked_at = now()
         WHERE user_id = $1 AND revoked_at IS NULL`, [target]);
    }
  });
}

export async function share(pool: Pool, actor: string, slug: string, target: string,
  role: Input<"grant">["role"] | null) {
  if (actor === target) fail(403);
  await new MetadataStore(pool).transaction(async client => {
    const app = await client.query<{ id: string, owner_id: string }>(
      "SELECT id, owner_id FROM milk.apps WHERE slug = $1 FOR UPDATE", [slug]);
    if (!app.rowCount) fail(404);
    const { id, owner_id } = app.rows[0];
    if (owner_id !== actor) fail(403);

    if (role) {
      const member = await client.query(`
        SELECT 1 FROM milk.workspace_members WHERE user_id = $1 AND NOT disabled FOR SHARE`, [target]);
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
