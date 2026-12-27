import { randomBytes } from "node:crypto";
import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import { z } from "zod";
import { SlugSchema, type Actor } from "../../../../packages/core/src/index.js";
import { body, fail } from "../auth/http.js";
import { dnsResolver, hostname, proves, type DomainResolver } from "./dns.js";

const route = "/api/apps/:slug/domains";
const input = z.strictObject({ host: z.string() });
type RecordRow = { host: string; challenge: string; verified: boolean };

interface Dependencies {
  pool: Pool;
  requireActor(c: Context): Promise<Actor>;
  publicOrigin: string;
  previousHost?: string;
  target?: string;
  resolver?: DomainResolver;
}

export function registerDomains(app: Hono, {
  pool, requireActor, publicOrigin, previousHost, target, resolver = dnsResolver(),
}: Dependencies) {
  const reserved = new Set([new URL(publicOrigin).hostname, previousHost?.split(":")[0], target]);
  function candidate(value: string) {
    const host = hostname(value, true);
    return host && !reserved.has(host) ? host : undefined;
  }

  async function owner(c: Context) {
    if (c.req.header("Authorization") !== undefined) fail(403);
    const actor = await requireActor(c);
    if (!target) fail(503);
    const slug = SlugSchema.safeParse(c.req.param("slug"));
    if (!slug.success) fail(400);
    const organization = c.get("milkOrganizationId") ?? "default";
    const { rows } = await pool.query<{ id: string; owner_id: string }>(
      "SELECT id, owner_id FROM milk.apps WHERE slug = $1 AND organization_id = $2",
      [slug.data, organization],
    );
    if (!rows.length) fail(404);
    if (rows[0].owner_id !== actor.id) fail(403);
    return { appId: rows[0].id, target };
  }

  async function change(c: Context) {
    const scope = await owner(c);
    const host = candidate((await body(c, input)).host) ?? fail(400);
    return { ...scope, host };
  }

  app.get(route, async c => {
    const { appId, target } = await owner(c);
    const { rows } = await pool.query<RecordRow>(
      "SELECT host, challenge, verified_at IS NOT NULL AS verified FROM milk.app_domains WHERE app_id = $1 ORDER BY host",
      [appId],
    );
    return c.json({ domains: rows.map(row => ({ ...row, target })) });
  });

  app.post(route, async c => {
    const { appId, host, target } = await change(c);
    const challenge = randomBytes(32).toString("hex");
    const result = await pool.query(
      `INSERT INTO milk.app_domains AS d (host, app_id, challenge) VALUES ($1, $2, $3)
       ON CONFLICT (host) DO UPDATE SET app_id = EXCLUDED.app_id,
         challenge = EXCLUDED.challenge, created_at = now()
       WHERE d.verified_at IS NULL AND d.created_at < now() - interval '24 hours'`,
      [host, appId, challenge],
    );
    if (!result.rowCount) {
      return c.json({ error: { code: "domain_conflict", message: "Adresse déjà réservée." } }, 409);
    }
    return c.json({ host, challenge, verified: false, target });
  });

  app.delete(route, async c => {
    const { appId, host } = await change(c);
    const result = await pool.query("DELETE FROM milk.app_domains WHERE host = $1 AND app_id = $2", [host, appId]);
    if (!result.rowCount) fail(404);
    return c.json({ ok: true });
  });

  app.post(route + "/verify", async c => {
    const { appId, host, target } = await change(c);
    const { rows } = await pool.query<{ challenge: string }>(
      "SELECT challenge FROM milk.app_domains WHERE host = $1 AND app_id = $2", [host, appId],
    );
    if (!rows.length) fail(404);
    const { challenge } = rows[0];
    const verified = await proves(resolver, host, challenge, target);
    // DNS can outlive the session or its organization selection.
    if ((await owner(c)).appId !== appId) fail(404);
    // Never apply an in-flight DNS result to a replacement reservation.
    const result = await pool.query(
      `UPDATE milk.app_domains SET verified_at = CASE WHEN $4 THEN now() ELSE NULL END,
         created_at = CASE WHEN NOT $4 AND verified_at IS NOT NULL THEN now() ELSE created_at END
       WHERE host = $1 AND app_id = $2 AND challenge = $3`, [host, appId, challenge, verified],
    );
    if (!result.rowCount) fail(404);
    return c.json({ host, challenge, verified, target });
  });

  return async function destination(authority: string) {
    // Ports belong to the incoming HTTP authority, never the DNS proof.
    const parts = /^([^:]+)(?::([1-9][0-9]{0,4}))?$/.exec(authority);
    if (!target || !parts || (parts[2] && Number(parts[2]) > 65535)) return;
    const host = candidate(parts[1]);
    if (!host) return;
    const { rows } = await pool.query<{ challenge: string; app_id: string }>(
      "SELECT challenge, app_id FROM milk.app_domains WHERE host = $1 AND verified_at IS NOT NULL", [host],
    );
    const record = rows[0];
    if (!record || !await proves(resolver, host, record.challenge, target)) return;
    const result = await pool.query<{ slug: string }>(
      `SELECT a.slug FROM milk.app_domains d JOIN milk.apps a ON a.id = d.app_id
       WHERE d.host = $1 AND d.app_id = $2 AND d.challenge = $3 AND d.verified_at IS NOT NULL`,
      [host, record.app_id, record.challenge],
    );
    return result.rows[0] && SlugSchema.parse(result.rows[0].slug);
  };
}
