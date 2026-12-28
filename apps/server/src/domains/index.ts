import { randomBytes } from "node:crypto";
import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import { routes, SlugSchema, type Actor } from "../../../../packages/core/src/index.js";
import { body, fail } from "../auth/http.js";
import { registerZones } from "./zones.js";
import { dnsResolver, hostname, proves, zoneProof, type DomainResolver } from "./dns.js";

const route = routes.domains.path;
type RecordRow = { host: string; challenge: string; verified: boolean; zone: string | null };

interface Dependencies {
  pool: Pool;
  requireActor(c: Context): Promise<Actor>;
  publicOrigin: string;
  previousHost?: string;
  target?: string;
  targets?: ReadonlyMap<string, string>;
  appDomain?: string;
  resolver?: DomainResolver;
}

export function registerDomains(app: Hono, {
  pool, requireActor, publicOrigin, previousHost, target, targets, appDomain, resolver = dnsResolver(),
}: Dependencies) {
  const reserved = new Set([new URL(publicOrigin).hostname, previousHost?.split(":")[0], target, appDomain,
    ...targets?.values() ?? []]);
  const cname = (host: string) => targets?.get(host) ?? targets?.get("*" + host.slice(host.indexOf("."))) ?? target;
  function candidate(value: string) {
    const host = hostname(value, true);
    return host && !reserved.has(host) && !(appDomain && host.endsWith("." + appDomain)) ? host : undefined;
  }

  registerZones(app, { pool, requireActor, publicOrigin, resolver, target, cname, candidate, reserved, appDomain });

  async function owner(c: Context) {
    if (c.req.header("Authorization") !== undefined) fail(403);
    const actor = await requireActor(c);
    if (!target && !appDomain) fail(503);
    const slug = SlugSchema.safeParse(c.req.param("slug"));
    if (!slug.success) fail(400);
    const organization = c.get("milkOrganizationId") ?? fail(403);
    const { rows } = await pool.query<{ id: string; owner_id: string }>(
      "SELECT id, owner_id FROM milk.apps WHERE slug = $1 AND organization_id = $2",
      [slug.data, organization],
    );
    if (!rows.length) fail(404);
    if (rows[0].owner_id !== actor.id) fail(403);
    return { appId: rows[0].id, slug: slug.data };
  }

  async function change(c: Context) {
    const scope = await owner(c);
    const host = candidate((await body(c, routes.addDomain.input)).host) ?? fail(400);
    return { ...scope, host, target: cname(host) ?? fail(503) };
  }

  app.get(route, async c => {
    const { appId, slug } = await owner(c);
    const managed = appDomain && slug + "." + appDomain;
    const { rows } = await pool.query<RecordRow>(
      `SELECT d.host, d.challenge, d.zone, d.verified_at IS NOT NULL AND (d.zone IS NULL OR z.verified_at IS NOT NULL) AS verified
       FROM milk.app_domains d LEFT JOIN milk.domain_zones z ON z.host=d.zone WHERE d.app_id=$1 ORDER BY d.host`,
      [appId],
    );
    // A changed target, reserved host or managed-only configuration
    // must not prevent an owner from releasing an earlier reservation.
    const domains = [];
    const inactive = [];
    for (const row of rows) {
      const destination = candidate(row.host) && cname(row.host);
      if (destination) domains.push({ ...row, zone: row.zone ?? undefined, target: destination });
      else inactive.push(row.host);
    }
    return c.json({
      domains, managed, allowCustom: target ? undefined : false,
      inactive: inactive.length ? inactive : undefined,
    });
  });

  app.post(route, async c => {
    const { appId, host, target } = await change(c);
    const challenge = randomBytes(32).toString("hex");
    const result = await pool.query(
      `INSERT INTO milk.app_domains AS d (host, app_id, challenge) VALUES ($1, $2, $3)
       ON CONFLICT (host) DO UPDATE SET app_id = EXCLUDED.app_id,
         challenge = EXCLUDED.challenge, created_at = now()
       WHERE d.zone IS NULL AND d.verified_at IS NULL AND d.created_at < now() - interval '24 hours'`,
      [host, appId, challenge],
    ).catch(error => {
      // The app was deleted after its owner was checked.
      if (error.code === "23503") fail(404);
      throw error;
    });
    if (!result.rowCount) {
      return c.json({ error: { code: "domain_conflict", message: "Adresse déjà réservée." } }, 409);
    }
    return c.json({ host, challenge, verified: false, target });
  });

  app.delete(route, async c => {
    const { appId } = await owner(c);
    const host = hostname((await body(c, routes.removeDomain.input)).host, true) ?? fail(400);
    const result = await pool.query("DELETE FROM milk.app_domains WHERE host = $1 AND app_id = $2", [host, appId]);
    if (!result.rowCount) fail(404);
    return c.json({ ok: true });
  });

  app.post(routes.verifyDomain.path, async c => {
    const { appId, host, target } = await change(c);
    const { rows } = await pool.query<{ challenge: string }>(
      "SELECT challenge FROM milk.app_domains WHERE host = $1 AND app_id = $2 AND zone IS NULL", [host, appId],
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
    if (!parts || (parts[2] && Number(parts[2]) > 65535)) return;
    if (appDomain && parts[1].endsWith("." + appDomain) && !reserved.has(parts[1])) {
      // This zone is controlled by the operator. Redirect any well-formed
      // slug alike, so this shortcut never discloses an app's existence.
      const slug = SlugSchema.safeParse(parts[1].slice(0, -appDomain.length - 1));
      return slug.success ? slug.data : undefined;
    }
    const host = candidate(parts[1]);
    if (!host) return;
    const destination = cname(host);
    if (!destination) return;
    const { rows } = await pool.query<{ challenge: string; app_id: string; zone: string | null }>(
      "SELECT challenge, app_id, zone FROM milk.app_domains WHERE host = $1 AND verified_at IS NOT NULL", [host],
    );
    const record = rows[0];
    if (!record) return;
    if (record.zone) {
      if (!(await zoneProof(resolver, record.zone, host, record.challenge, destination)).verified) return;
    } else if (!await proves(resolver, host, record.challenge, destination)) return;
    const result = await pool.query<{ slug: string }>(
      `SELECT a.slug FROM milk.app_domains d JOIN milk.apps a ON a.id = d.app_id
       WHERE d.host = $1 AND d.app_id = $2 AND d.challenge = $3 AND d.verified_at IS NOT NULL AND a.version>0
         AND (d.zone IS NULL OR EXISTS (SELECT FROM milk.domain_zones z WHERE z.host=d.zone
           AND z.organization_id=a.organization_id AND z.challenge=d.challenge AND z.verified_at IS NOT NULL))`,
      [host, record.app_id, record.challenge],
    );
    return result.rows[0] && SlugSchema.parse(result.rows[0].slug);
  };
}
