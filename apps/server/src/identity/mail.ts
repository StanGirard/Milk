import type { Hono } from "hono";
import { routes } from "../../../../packages/core/src/index.js";
import { digest } from "../auth/credentials.js";
import { attemptLimit, body, fail } from "../auth/http.js";
import { displayOrganizationName } from "../base/index.js";
import type { IdentityOptions } from "./index.js";
import { delivery, mailFailure } from "./delivery.js";

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function message(name: string, link: string) {
  const subject = "Votre invitation à rejoindre Milk";
  const footer = "Ce lien est à usage unique. Si vous n’attendiez pas cette invitation, ignorez ce message.";
  return {
    subject,
    text: `Vous êtes invité à rejoindre « ${name} » sur Milk.\n\nAccepter l’invitation : ${link}\n\n${footer}`,
    html: `<p>Vous êtes invité à rejoindre « ${escapeHtml(name)} » sur Milk.</p>` +
      `<p><a href="${escapeHtml(link)}">Accepter l’invitation</a></p><p>${footer}</p>`,
  };
}

export function registerMail(app: Hono, { pool, publicOrigin, requireAdmin }: IdentityOptions) {
  const send = delivery(process.env);
  if (!send && process.env.MILK_EMAIL_FROM?.trim()) console.error("E-mail disabled: incomplete or conflicting settings");
  const limitSender = attemptLimit();
  const limitRecipient = attemptLimit();

  app.post(routes.emailInvite.path, async c => {
    c.header("Cache-Control", "no-store");
    const admin = await requireAdmin(c);
    const org = c.get("milkOrganizationId");
    if (!org) fail(403);
    if (!send) fail(503);
    const { token, email } = await body(c, routes.emailInvite.input);
    limitSender(admin.id);
    const hash = digest(token);
    const id = "milk-invite-" + hash;
    const { rows } = await pool.query<{ name: string; expires_at: Date }>(`
      SELECT o.name, i.expires_at FROM milk.invites i
      JOIN milk.organizations o ON o.id = i.organization_id
      JOIN milk.workspace_members m ON m.organization_id = i.organization_id AND m.user_id = i.created_by
      WHERE i.organization_id = $1 AND i.created_by = $2 AND m.is_admin AND NOT m.disabled
        AND i.token_hash = $3 AND i.email = $4 AND i.used_at IS NULL AND i.expires_at > clock_timestamp()`,
      [org, admin.id, hash, email]);
    if (!rows.length) fail(404);
    limitRecipient(email);
    // Deduplicate across workers with a short claim. Never hold a connection
    // or a lock while waiting for the relay. An abandoned claim expires.
    const claimed = await pool.query(`
      WITH expired AS (DELETE FROM public.verification
        WHERE identifier = 'milk-invite' AND "expiresAt" <= now() AND id <> $1)
      INSERT INTO public.verification AS v (id, identifier, value, "expiresAt")
      VALUES ($1, 'milk-invite', 'sending', now() + interval '1 minute')
      ON CONFLICT (id) DO UPDATE SET value = excluded.value, "expiresAt" = excluded."expiresAt"
        WHERE v."expiresAt" <= now()`, [id]);
    if (!claimed.rowCount) return c.json({ ok: true });
    try {
      const link = publicOrigin + "/join#token=" + encodeURIComponent(token);
      await send({ to: email, id, ...message(displayOrganizationName(rows[0].name), link) }).catch(error => {
        mailFailure(error);
        throw error;
      });
      await pool.query(`UPDATE public.verification SET value = 'sent', "expiresAt" = $2 WHERE id = $1`,
        [id, rows[0].expires_at]);
    } catch {
      // Release the claim to permit a retry with the same provider key.
      await pool.query("DELETE FROM public.verification WHERE id = $1", [id]).catch(() => {});
      fail(503);
    }
    return c.json({ ok: true });
  });
}
