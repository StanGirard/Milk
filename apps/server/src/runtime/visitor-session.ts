import { verifyPassword } from "better-auth/crypto";
import type { Context, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Pool } from "pg";
import { routes, SlugSchema } from "../../../../packages/core/src/index.js";
import { digest, issue } from "../auth/credentials.js";
import { body, fail, requireBrowser } from "../auth/http.js";

const lifetime = 12 * 60 * 60;
function cookie(origin: string, slug: string) {
  return (origin.startsWith("https:") ? "__Host-" : "") + "milk-visit-" + slug;
}

export function visitorKey(c: Context, origin: string, slug: string) {
  if (!SlugSchema.safeParse(slug).success) fail(404);
  const credential = getCookie(c, cookie(origin, slug));
  return credential && /^[A-Za-z0-9_-]{43}$/.test(credential) ? digest(credential) : null;
}

function write(c: Context, origin: string, slug: string, value: string) {
  setCookie(c, cookie(origin, slug), value, {
    httpOnly: true, sameSite: "Lax", secure: origin.startsWith("https:"), path: "/", maxAge: value ? lifetime : 0,
  });
}

export function registerVisitorSessions(app: Hono, pool: Pool, origin: string) {
  let verifying = 0;
  app.post(routes.unlockPublic.path, async c => {
    c.header("Cache-Control", "private, no-store");
    requireBrowser(c, origin);
    const slug = c.req.param("slug");
    const previous = visitorKey(c, origin, slug);
    const { password } = await body(c, routes.unlockPublic.input);
    // Reserve an attempt before password verification across all replicas.
    // Successful visits release their place. Bound expensive work locally too.
    if (verifying >= 4) fail(429);
    verifying++;
    let shareId: string;
    try {
      const { rows: [grant] } = await pool.query<{ share_id: string; password_hash: string }>(`
        update milk.protected_apps p
        set attempts=case when p.reset_at<=now() then 1 else p.attempts+1 end,
            reset_at=case when p.reset_at<=now() then now()+interval '1 minute' else p.reset_at end
        from milk.apps a join milk.workspace_members w on
          w.organization_id=a.organization_id and w.user_id=a.owner_id
        where a.id=p.app_id and a.slug=$1 and a.version>0 and not w.disabled
          and (p.attempts<10 or p.reset_at<=now())
        returning p.share_id,p.password_hash`, [slug]);
      if (!grant) {
        const { rowCount } = await pool.query(`select from milk.protected_apps p
          join milk.apps a on a.id=p.app_id where a.slug=$1`, [slug]);
        fail(rowCount ? 429 : 404);
      }
      if (!await verifyPassword({ hash: grant.password_hash, password })) fail(401);
      shareId = grant.share_id;
    } finally { verifying--; }

    // Re-check the exact grant under lock after hashing. A concurrent change
    // either removed it already or will cascade to this new session.
    const value = issue();
    const { rowCount } = await pool.query(`with unlocked as (
        update milk.protected_apps set attempts=greatest(0,attempts-1)
        where share_id=$1 returning share_id
      ), expired as (
        delete from milk.visitor_sessions where expires_at<=now() or (share_id=$1 and token_hash=$2)
      )
      insert into milk.visitor_sessions(share_id,token_hash,expires_at)
      select share_id,$3,now()+make_interval(secs=>$4) from unlocked`,
    [shareId, previous, digest(value), lifetime]);
    if (!rowCount) fail(401);
    write(c, origin, slug, value);
    return c.json({ ok: true });
  });

  app.post(routes.lockPublic.path, async c => {
    c.header("Cache-Control", "private, no-store");
    requireBrowser(c, origin);
    const slug = c.req.param("slug");
    const credential = visitorKey(c, origin, slug);
    await body(c, routes.lockPublic.input);
    if (credential) await pool.query(`delete from milk.visitor_sessions s using milk.protected_apps p,milk.apps a
      where a.slug=$1 and a.id=p.app_id and s.share_id=p.share_id and s.token_hash=$2`, [slug, credential]);
    write(c, origin, slug, "");
    return c.json({ ok: true });
  });
}
