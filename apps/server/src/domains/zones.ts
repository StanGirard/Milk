import { randomBytes } from "node:crypto";
import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import { getDomain } from "tldts";
import { routes, type Actor } from "../../../../packages/core/src/index.js";
import { body, fail, requireBrowser } from "../auth/http.js";
import { MetadataStore } from "../base/index.js";
import { access, authorize } from "../publisher/catalog.js";
import { fail as reject } from "../publisher/errors.js";
import { hostname, zoneProof, type DomainResolver } from "./dns.js";

interface Dependencies {
  pool: Pool;
  requireActor(c: Context): Promise<Actor>;
  publicOrigin: string;
  resolver: DomainResolver;
  target?: string;
  cname(host: string): string | undefined;
  candidate(host: string): string | undefined;
  reserved: Set<string | undefined>;
  appDomain?: string;
}

type Row = { host: string; challenge: string; assigned: number; verified: boolean };
const route = routes.zones.path;
const conflict = () => reject(409, "DOMAIN_CONFLICT", "Adresse réservée ou encore utilisée par une application.");

export function registerZones(app: Hono, deps: Dependencies) {
  const { pool, requireActor, publicOrigin, resolver, target, cname, candidate, reserved, appDomain } = deps;
  const store = new MetadataStore(pool);
  function root(input: string) {
    const host = hostname(input);
    if (!host || host.length > 189 || reserved.has(host) || (appDomain && host.endsWith("." + appDomain))
        || !getDomain(host, { allowPrivateDomains: true })) fail(400);
    return host;
  }

  async function session(c: Context, admin = false) {
    requireBrowser(c, publicOrigin);
    const actor = await requireActor(c);
    if (!target) fail(503);
    const org: string = c.get("milkOrganizationId") ?? fail(403);
    const { rows: [member] } = await pool.query<{ admin: boolean }>(
      "select is_admin as admin from milk.workspace_members where organization_id=$1 and user_id=$2 and not disabled",
      [org, actor.id]);
    if (!member || (admin && !member.admin)) fail(403);
    return { org, actor: actor.id, admin: member.admin };
  }

  app.get(route, async c => {
    const { org, admin } = await session(c);
    const { rows } = await pool.query<Row>(`select z.host, z.challenge, z.verified_at is not null as verified,
      (select count(*)::int from milk.app_domains d where d.zone=z.host) as assigned
      from milk.domain_zones z where organization_id=$1 and ($2 or verified_at is not null) order by host`, [org, admin]);
    return c.json({ admin, zones: rows.map(({ host, verified, challenge, assigned }) => ({
      host, verified, target: cname("*." + host), assigned, ...(admin && { challenge }),
    })) });
  });

  app.post(route, async c => {
    const { org, actor } = await session(c, true);
    const host = root((await body(c, routes.addZone.input)).host);
    const challenge = "milk-zone-" + randomBytes(24).toString("hex");
    const result = await pool.query(`insert into milk.domain_zones as z (host,organization_id,challenge)
      select $1,$2,$3 from milk.workspace_members where organization_id=$2 and user_id=$4 and is_admin and not disabled
      on conflict (host) do update set organization_id=excluded.organization_id,challenge=excluded.challenge,created_at=now()
      where z.verified_at is null and z.created_at < now() - interval '24 hours'
        and not exists(select from milk.app_domains d where d.zone=z.host)`, [host, org, challenge, actor]);
    if (!result.rowCount) conflict();
    return c.json({ host, challenge, verified: false, assigned: 0, target: cname("*." + host) });
  });

  app.post(routes.verifyZone.path, async c => {
    const { org, actor } = await session(c, true);
    const host = root((await body(c, routes.verifyZone.input)).host);
    const { rows: [row] } = await pool.query<Row>(
      "select challenge from milk.domain_zones where host=$1 and organization_id=$2", [host, org]);
    if (!row) fail(404);
    // A one-off DNS record for an app does not prove a wildcard exists.
    const probe = "milk-" + randomBytes(12).toString("hex") + "." + host;
    const proof = await zoneProof(resolver, host, probe, row.challenge, cname("*." + host)!);
    const after = await session(c, true);
    if (after.org !== org || after.actor !== actor) fail(403);
    const result = await pool.query(`update milk.domain_zones set verified_at=case when $4 then now() else null end,
        created_at=case when not $4 and verified_at is not null then now() else created_at end
      where host=$1 and organization_id=$2 and challenge=$3`, [host, org, row.challenge, proof.verified]);
    if (!result.rowCount) fail(404);
    return c.json(proof);
  });

  app.delete(route, async c => {
    const { org, actor } = await session(c, true);
    // Even a root newly reserved by the operator must be removable.
    const host = hostname((await body(c, routes.removeZone.input)).host) ?? fail(400);
    const result = await pool.query(`delete from milk.domain_zones where host=$1 and organization_id=$2
      and exists(select from milk.workspace_members where organization_id=$2 and user_id=$3 and is_admin and not disabled)`,
      [host, org, actor]).catch(err => {
      if (err.code === "23503") conflict();
      throw err;
    });
    if (!result.rowCount) fail(404);
    return c.json({ ok: true });
  });

  app.post(routes.subdomain.path, async c => {
    const { org, actor } = await session(c);
    const { zone: input, label } = await body(c, routes.subdomain.input);
    const zone = root(input);
    const host = candidate(label + "." + zone) ?? fail(400);
    const slug = c.req.param("slug");
    const destination = cname(host) ?? fail(503);
    const { rows: [binding] } = await pool.query<{ id: string; challenge: string }>(`
      select a.id, z.challenge from milk.apps a join milk.domain_zones z using (organization_id)
      where a.slug=$1 and a.organization_id=$2 and a.owner_id=$3 and z.host=$4 and z.verified_at is not null`,
      [slug, org, actor, zone]);
    if (!binding) fail(404);
    const proof = await zoneProof(resolver, zone, host, binding.challenge, destination);
    if (!proof.verified) reject(409, "DNS_MISMATCH", "Le TXT du domaine ou le CNAME de ce nom est introuvable.");
    const after = await session(c);
    if (after.org !== org || after.actor !== actor) fail(403);
    await store.transaction(async client => {
      const current = await access(client, actor, org, slug, true);
      authorize(current.role, "owner");
      if (current.id !== binding.id) fail(404);
      const zoneLock = await client.query(`select from milk.domain_zones where host=$1 and organization_id=$2
        and challenge=$3 and verified_at is not null for share`, [zone, org, binding.challenge]);
      if (!zoneLock.rowCount) fail(404);
      const assigned = await client.query(`insert into milk.app_domains as d (host,app_id,zone,challenge,verified_at)
        values ($1,$2,$3,$4,now()) on conflict (host) do update set app_id=excluded.app_id,zone=excluded.zone,
        challenge=excluded.challenge,verified_at=now(),created_at=now()
        where d.zone is null and d.verified_at is null and d.created_at<now()-interval '24 hours'`,
        [host, binding.id, zone, binding.challenge]);
      if (!assigned.rowCount) conflict();
      await client.query(`insert into milk.audit(actor_id,app_id,action,details)
        values ($1,$2,'domain.assign',$3)`, [actor, binding.id, { host }]);
    });
    return c.json({ host, zone, challenge: binding.challenge, verified: true, target: destination });
  });
}
