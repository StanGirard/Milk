import { createHash, randomBytes } from "node:crypto";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Pool, PoolClient } from "pg";
import type { GuestSession } from "../../../../packages/core/src/index.js";
import { requireBrowser } from "../auth/http.js";

export const lifetime = 12 * 60 * 60;
export const opaque = () => randomBytes(32).toString("base64url");
export const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const ready = `a.version>0 and exists(select from milk.app_services provider
  where provider.app_id=a.id and provider.service='email' and provider.enabled and provider.ciphertext is not null
    and (provider.settings->>'senderId' is null or provider.settings->>'recipients'='any'))
  and exists(select from milk.workspace_members owner where owner.organization_id=a.organization_id
    and owner.user_id=a.owner_id and not owner.disabled)`;

// Keep the two SQL trust paths disjoint. A portal token cannot stand in for
// an app session, and guest membership alone never authorizes a preview.
export function guestJoin(actor: "$2" | "$4") {
  return `join milk.app_guests w on w.app_id=a.id and w.user_id=${actor}
    join milk.guest_sessions gs on gs.user_id=w.user_id and gs.id=$6 and gs.expires_at>now() and ${ready}`;
}

function cookie(origin: string, slug: string) {
  return (origin.startsWith("https:") ? "__Host-" : "") + "milk-guest-" + slug;
}

export function read(c: Context, origin: string, slug: string) {
  requireBrowser(c, origin);
  const token = getCookie(c, cookie(origin, slug));
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? hash(token) : undefined;
}

export function write(c: Context, origin: string, slug: string, token: string) {
  setCookie(c, cookie(origin, slug), token, {
    httpOnly: true, sameSite: "Lax", secure: origin.startsWith("https:"), path: "/", maxAge: token ? lifetime : 0,
  });
}

type Row = { organization: string; session: string; id: string; email: string; guest: string;
  name: string; version: number; revisionId: string };

export async function identity(c: Context, pool: Pool, origin: string, slug: string) {
  const credential = read(c, origin, slug);
  if (!credential) return;
  const { rows: [found] } = await pool.query<Row>(`select a.organization_id as organization,
      g.user_id as id,g.email,g.name as guest,s.id as session,a.name,a.version,a.revision_id as "revisionId"
    from milk.guest_sessions s join milk.app_guests g using(user_id)
    join milk.apps a on a.id=g.app_id where s.token_hash=$1 and s.expires_at>now()
      and a.slug=$2 and ${ready}`, [credential, slug]);
  if (!found) return;
  const { id, email, name, revisionId, version, organization, session, guest } = found;
  const app: GuestSession = { user: { id, email, name: guest }, name, revisionId, version };
  return { app, session, organization };
}

// Called while holding the app lock. Turning off email invalidates both
// outstanding links and sessions. Re-enabling it cannot revive them.
export async function expireGuests(client: PoolClient, appId: string) {
  await client.query("update milk.app_guests set link_digest=null,link_expires_at=null where app_id=$1", [appId]);
  await client.query(`delete from milk.guest_sessions where user_id in
    (select user_id from milk.app_guests where app_id=$1)`, [appId]);
}
