import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { digest } from "../auth/credentials.js";
import { attemptLimit, body, fail } from "../auth/http.js";
import { MetadataStore } from "../base/index.js";
import type { IdentityOptions } from "./index.js";

const request = z.strictObject({
  email: z.email().max(254).toLowerCase(), token: z.string().regex(/^[\w-]{43}$/),
});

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
  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.MILK_EMAIL_FROM?.trim();
  const endpoint = URL.parse(process.env.MILK_EMAIL_ENDPOINT ?? "https://api.resend.com/emails");
  const store = new MetadataStore(pool);
  const limitSender = attemptLimit();
  const limitRecipient = attemptLimit();

  app.post("/api/invites/email", async c => {
    c.header("Cache-Control", "no-store");
    const admin = await requireAdmin(c);
    const org = (c.var as { milkOrganizationId?: string }).milkOrganizationId ?? "default";
    if (!org) fail(403);
    if (!key || !from || /[\r\n]/.test(from) || endpoint?.protocol !== "https:" ||
        endpoint.username || endpoint.password || endpoint.hash) fail(503);
    const { token, email } = await body(c, request);
    limitSender(admin.id);
    const hash = digest(token);
    const id = "milk-invite-" + hash;

    await store.transaction(async client => {
      // Lock against redemption/revocation during the bounded delivery attempt.
      const { rows } = await client.query<{ name: string; expires_at: Date }>(`
        SELECT o.name, i.expires_at FROM milk.invites i
        JOIN milk.organizations o ON o.id = i.organization_id
        JOIN milk.workspace_members m ON m.organization_id = i.organization_id AND m.user_id = i.created_by
        WHERE i.organization_id = $1 AND i.created_by = $2 AND m.is_admin AND NOT m.disabled
          AND i.token_hash = $3 AND i.email = $4 AND i.used_at IS NULL AND i.expires_at > clock_timestamp()
        FOR UPDATE OF i FOR SHARE OF m`, [org, admin.id, hash, email]);
      if (!rows.length) fail(404);
      // Deduplicate across workers. Rollback permits retry with the same provider key.
      const claimed = await client.query(`
        WITH expired AS (DELETE FROM public.verification
          WHERE identifier = 'milk-invite' AND "expiresAt" <= now())
        INSERT INTO public.verification (id, identifier, value, "expiresAt")
        VALUES ($1, 'milk-invite', 'sent', $2) ON CONFLICT DO NOTHING`, [id, rows[0].expires_at]);
      if (!claimed.rowCount) return;
      limitRecipient(email);
      const link = publicOrigin + "/join#token=" + encodeURIComponent(token);
      const response = await fetch(endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: "Bearer " + key, "Content-Type": "application/json", "Idempotency-Key": id,
        },
        body: JSON.stringify({ from, to: [email], ...message(rows[0].name, link) }),
      });
      await response.body?.cancel();
      if (!response.ok) fail(503);
    }).catch(error => {
      if (error instanceof HTTPException) throw error;
      fail(503);
    });
    return c.json({ ok: true });
  });
}
