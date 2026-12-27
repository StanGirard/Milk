import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import { routes, type Actor } from "../../../../packages/core/src/index.js";
import { digest, issue } from "./credentials.js";
import { body, fail, param } from "./http.js";

export function registerInvites(app: Hono, pool: Pool, requireAdmin: (c: Context) => Promise<Actor>) {
  app.post(routes.invite.path, async c => {
    const admin = await requireAdmin(c);
    const { email } = await body(c, routes.invite.input);
    const token = issue();
    const { rows } = await pool.query(`
      INSERT INTO milk.invites(token_hash, email, created_by, organization_id, expires_at)
      SELECT $1, $2, user_id, organization_id, now() + interval '24 hours'
        FROM milk.workspace_members WHERE user_id = $3 AND organization_id = $4
         AND is_admin AND NOT disabled FOR SHARE
      RETURNING expires_at AS "expiresAt"`,
      [digest(token), email?.toLowerCase(), admin.id, c.get("milkOrganizationId")]);
    if (!rows.length) fail(403);
    return c.json({ token, expiresAt: rows[0].expiresAt });
  });

  app.get(routes.pendingInvites.path, async c => {
    const admin = await requireAdmin(c);
    const { rows } = await pool.query(`
      SELECT i.id, i.email, i.created_at AS "createdAt", i.expires_at AS "expiresAt", v.id IS NOT NULL AS sent
        FROM milk.invites i
        JOIN milk.workspace_members m ON m.organization_id = i.organization_id
        LEFT JOIN public.verification v ON v.identifier = 'milk-invite' AND v.id = 'milk-invite-' || i.token_hash
          AND v.value = 'sent'
       WHERE i.organization_id = $1 AND m.user_id = $2 AND m.is_admin AND NOT m.disabled
         AND i.used_at IS NULL AND i.expires_at > clock_timestamp()
       ORDER BY i.created_at DESC, i.id`, [c.get("milkOrganizationId"), admin.id]);
    return c.json({ invites: rows });
  });

  app.delete(routes.revokeInvite.path, async c => {
    const admin = await requireAdmin(c);
    await body(c, routes.revokeInvite.input);
    const result = await pool.query(`
      UPDATE milk.invites i SET expires_at = clock_timestamp()
       WHERE i.id = $1 AND i.organization_id = $2 AND i.used_at IS NULL AND i.expires_at > clock_timestamp()
         AND EXISTS (SELECT FROM milk.workspace_members m WHERE m.organization_id = i.organization_id
           AND m.user_id = $3 AND m.is_admin AND NOT m.disabled FOR SHARE)`,
      [param(c, "id"), c.get("milkOrganizationId"), admin.id]);
    if (!result.rowCount) fail(404);
    return c.json({ ok: true });
  });
}
