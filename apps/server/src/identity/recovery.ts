import { hashPassword } from "better-auth/crypto";
import type { Hono } from "hono";
import { routes } from "../../../../packages/core/src/index.js";
import { digest, issue, revokeCredentials } from "../auth/credentials.js";
import { attemptLimit, body, fail, requireBrowser } from "../auth/http.js";
import { MetadataStore } from "../base/index.js";
import { delivery } from "./delivery.js";
import type { IdentityOptions } from "./index.js";

export function registerRecovery(app: Hono, { pool, publicOrigin }: IdentityOptions) {
  const store = new MetadataStore(pool);
  const send = delivery(process.env);
  const limitRequest = attemptLimit();
  const limitReset = attemptLimit();

  async function sendLink(email: string) {
    if (!send) return;
    const token = issue();
    const id = "milk-reset-" + digest(token);
    const created = await store.transaction(async db => {
      const account = await db.query<{ id: string }>(`
        SELECT u.id FROM public."user" u JOIN public.account a ON a."userId" = u.id
         WHERE u.email = $1 AND a."providerId" = 'credential' AND a.password IS NOT NULL
           AND EXISTS (SELECT 1 FROM milk.workspace_members WHERE user_id = u.id AND NOT disabled)
         FOR UPDATE OF u`, [email]);
      if (!account.rowCount) return false;
      const result = await db.query(`
        WITH expired AS (DELETE FROM public.verification
          WHERE identifier = 'milk-reset' AND "expiresAt" <= now())
        INSERT INTO public.verification (id, identifier, value, "expiresAt")
          SELECT $1, 'milk-reset', $2, now() + interval '15 minutes'
          WHERE NOT EXISTS (SELECT FROM public.verification WHERE identifier = 'milk-reset'
            AND value = $2 AND "createdAt" > now() - interval '1 minute')`, [id, account.rows[0].id]);
      return result.rowCount === 1;
    });
    if (!created) return;
    const link = publicOrigin + "/reset#token=" + token;
    const note = "Ce lien est valable 15 minutes et ne peut servir qu’une fois. Si vous n’avez rien demandé, ignorez ce message.";
    await send({
      to: email, id, subject: "Réinitialiser votre mot de passe Milk",
      text: "Choisir un nouveau mot de passe Milk\n\n" + link + "\n\n" + note,
      html: '<p><a href="' + link + '">Choisir un nouveau mot de passe Milk</a></p><p>' + note + '</p>',
    }).catch(async () => {
      await pool.query("DELETE FROM public.verification WHERE identifier = 'milk-reset' AND id = $1", [id]);
    });
  }

  app.post(routes.requestReset.path, async c => {
    c.header("Cache-Control", "no-store");
    requireBrowser(c, publicOrigin);
    if (!send) fail(503);
    const { email } = await body(c, routes.requestReset.input);
    limitRequest(email);
    // Neither response time nor content should reflect account existence
    // or a relay failure. Never log the message, address or provider error.
    void sendLink(email).catch(() => {});
    return c.json({ ok: true });
  });

  app.post(routes.resetPassword.path, async c => {
    c.header("Cache-Control", "no-store");
    requireBrowser(c, publicOrigin);
    const { token, newPassword } = await body(c, routes.resetPassword.input);
    const id = "milk-reset-" + digest(token);
    limitReset(id);
    await store.transaction(async db => {
      // Always lock the account before the link. Concurrent resets, changes
      // and logins serialize on this same row, including across replicas.
      const user = await db.query<{ id: string }>(`
        SELECT u.id FROM public."user" u JOIN public.verification v ON v.value = u.id
          WHERE v.id = $1 AND v.identifier = 'milk-reset' AND v."expiresAt" > clock_timestamp()
          FOR UPDATE OF u`, [id]);
      if (!user.rowCount) fail(400);
      const userId = user.rows[0].id;
      const claim = await db.query(`
        DELETE FROM public.verification WHERE id = $1 AND identifier = 'milk-reset'
          AND value = $2 AND "expiresAt" > clock_timestamp()`, [id, userId]);
      if (!claim.rowCount) fail(400);
      const member = await db.query(`
        SELECT 1 FROM milk.workspace_members WHERE user_id = $1 AND NOT disabled LIMIT 1 FOR SHARE`, [userId]);
      if (!member.rowCount) fail(400);
      const changed = await db.query(`
        UPDATE public.account SET password = $1, "updatedAt" = now()
          WHERE "userId" = $2 AND "providerId" = 'credential' AND password IS NOT NULL`,
        [await hashPassword(newPassword), userId]);
      if (changed.rowCount !== 1) fail(400);
      await db.query('DELETE FROM public."session" WHERE "userId" = $1', [userId]);
      await revokeCredentials(db, userId);
    });
    return c.json({ ok: true });
  });
}
