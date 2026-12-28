import type { Context, Hono } from "hono";
import type { PoolClient } from "pg";
import { routes, SlugSchema, type Actor } from "../../../../packages/core/src/index.js";
import { attemptLimit, body, fail, param, requireBrowser } from "../auth/http.js";
import { MetadataStore } from "../base/index.js";
import { access, activeMembers, authorize, type Access } from "../publisher/catalog.js";
import { fail as reject } from "../publisher/errors.js";
import { organization } from "../runtime/organization.js";
import type { ServiceContext } from "../services/common.js";
import { sendEmail } from "../services/mail.js";
import { hash, identity, lifetime, opaque, read, ready, write } from "./session.js";

const slug = (c: Context) => {
  const value = SlugSchema.safeParse(param(c, "slug"));
  if (!value.success) fail(400);
  return value.data;
};
const ok = { ok: true } as const;

export function registerGuests(app: Hono, ctx: ServiceContext, deps: {
  publicOrigin: string; requireActor(c: Context): Promise<Actor>;
}) {
  const store = new MetadataStore(ctx.pool);
  const origin = deps.publicOrigin;
  const limited = attemptLimit(120);
  const confirmations = attemptLimit(300);

  async function owner<T>(c: Context, action: string | null, work: (client: PoolClient, app: Access) => Promise<T>) {
    requireBrowser(c, origin);
    const { id } = await deps.requireActor(c);
    const org = organization(c);
    return store.transaction(async client => {
      if (!(await activeMembers(client, org, [id])).has(id)) fail(403);
      const current = await access(client, id, org, slug(c), action !== null);
      authorize(current.role, "owner");
      const result = await work(client, current);
      if (action) await client.query("insert into milk.audit(app_id,actor_id,action) values($1,$2,$3)", [current.id, id, action]);
      return result;
    });
  }
  app.get(routes.guests.path, async c => c.json(await owner(c, null, async (client, app) => {
    const status = await client.query("select from milk.apps a where id=$1 and " + ready, [app.id]);
    const { rows } = await client.query<{ id: string; name: string; email: string; last_login: Date | null }>(
      "select user_id as id,name,email,last_login from milk.app_guests where app_id=$1 order by name,email", [app.id]);
    return { ready: !!status.rowCount, guests: rows.map(({ last_login, ...guest }) =>
      ({ ...guest, lastLogin: last_login?.toISOString() ?? null })) };
  })));
  app.post(routes.addGuest.path, async c => {
    const { name, email } = await body(c, routes.addGuest.input);
    return c.json(await owner(c, "guest.add", async (client, app) => {
      const status = await client.query("select from milk.apps a where id=$1 and " + ready, [app.id]);
      if (!status.rowCount) reject(409, "SENDER_REQUIRED", "Connect Resend and publish the app");
      const created = await client.query(`insert into milk.app_guests(app_id,name,email)
        select $1,$2,$3 where (select count(*) from milk.app_guests where app_id=$1)<250 on conflict do nothing`, [app.id, name, email]);
      if (!created.rowCount) reject(409, "GUEST_CONFLICT", "Address already invited or quota reached");
      return ok;
    }));
  });
  app.delete(routes.revokeGuest.path, async c => {
    await body(c, routes.revokeGuest.input);
    return c.json(await owner(c, "guest.remove", async (client, app) => {
      const result = await client.query("delete from milk.app_guests where app_id=$1 and user_id=$2", [app.id, param(c, "guest")]);
      if (!result.rowCount) fail(404);
      return ok;
    }));
  });

  // No portal account is created. The only possible recipients are exact
  // addresses authorized by an owner with a working sender on the live app.
  app.get(routes.guestSession.path, async c => {
    c.header("Cache-Control", "private, no-store");
    return c.json({ session: (await identity(c, ctx.pool, origin, slug(c)))?.app ?? null });
  });
  app.post(routes.guestRequest.path, async c => {
    requireBrowser(c, origin);
    const address = slug(c);
    const { email } = await body(c, routes.guestRequest.input);
    limited(address + "/" + email);
    const ticket = opaque();
    const { rows: [target] } = await ctx.pool.query<{
      app_id: string; organization_id: string; revision_id: string; user_id: string;
    }>(`update milk.app_guests g set link_digest=$1,link_expires_at=now()+interval '15 minutes',requested_at=now()
      from milk.apps a where a.id=g.app_id and a.slug=$2 and g.email=$3 and ${ready}
      and (g.requested_at is null or g.requested_at<now()-interval '1 minute')
      returning g.app_id,g.user_id,a.revision_id,a.organization_id`, [hash(ticket), address, email]);
    if (target) {
      const url = origin + "/acces/" + address + "#ticket=" + ticket;
      try {
        await sendEmail(ctx, {
          actorId: target.user_id, appId: target.app_id, environment: "production",
          organizationId: target.organization_id, revisionId: target.revision_id,
        }, {
          to: email, subject: "Milk · Connexion à " + address,
          text: "Ouvrez ce lien pour accéder à l’application " + address + " sur Milk. " +
            "Il expire dans 15 minutes et ne fonctionne qu’une fois.\n\n" + url +
            "\n\nSi vous n’avez pas demandé ce message, ignorez-le.",
        }, "signin");
      } catch {
        // Keep delivery errors in the owner's service counters. Do not return
        // provider details, account existence or a ticket to an anonymous caller.
        await ctx.pool.query("update milk.app_guests set link_digest=null,link_expires_at=null where user_id=$1 and link_digest=$2",
          [target.user_id, hash(ticket)]);
      }
    }
    return c.json(ok);
  });
  app.post(routes.guestEnter.path, async c => {
    requireBrowser(c, origin);
    const address = slug(c);
    const { ticket } = await body(c, routes.guestEnter.input);
    confirmations(hash(ticket));
    const token = opaque();
    await store.transaction(async client => {
      const { rows: [guest] } = await client.query<{ user_id: string }>(`update milk.app_guests g
        set link_digest=null,link_expires_at=null,last_login=now()
        from milk.apps a where g.app_id=a.id and a.slug=$1 and g.link_digest=$2
          and g.link_expires_at>now() and ${ready} returning g.user_id`, [address, hash(ticket)]);
      if (!guest) fail(401);
      await client.query(`delete from milk.guest_sessions where user_id=$1 and (expires_at<=now() or id in
        (select id from milk.guest_sessions where user_id=$1 order by created_at desc offset 7))`, [guest.user_id]);
      await client.query(`insert into milk.guest_sessions(user_id,token_hash,expires_at)
        values ($1,$2,now()+$3 * interval '1 second')`, [guest.user_id, hash(token), lifetime]);
    });
    write(c, origin, address, token);
    return c.json(ok);
  });
  app.post(routes.guestLeave.path, async c => {
    const address = slug(c);
    const credential = read(c, origin, address);
    await body(c, routes.guestLeave.input);
    if (credential) await ctx.pool.query(`delete from milk.guest_sessions s using milk.app_guests g,milk.apps a
      where s.user_id=g.user_id and g.app_id=a.id and a.slug=$1 and s.token_hash=$2`, [address, credential]);
    write(c, origin, address, "");
    return c.json(ok);
  });
}
