import type { Pool } from "pg";
import type { Role, WorkspaceMember } from "../../../../packages/core/src/index.js";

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
