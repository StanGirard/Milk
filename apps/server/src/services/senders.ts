import { randomUUID } from "node:crypto";
import type { Context, Hono } from "hono";
import type { PoolClient } from "pg";
import {
  EmailConfigSchema, ResendKeySchema, SenderRefSchema, routes, type Actor, type EmailConfig,
} from "../../../../packages/core/src/index.js";
import { body, param, requireBrowser } from "../auth/http.js";
import { MetadataStore } from "../base/index.js";
import { expireGuests } from "../guests/session.js";
import { fail } from "../publisher/errors.js";
import { organization } from "../runtime/organization.js";
import { open, problem, seal, ServiceError, writeConfig, type Binding, type ServiceContext, type Stored } from "./common.js";

const privateKey = ResendKeySchema.required();
const identity = EmailConfigSchema.omit({ senderId: true });
const purpose = "resend:team";
type Row = { id: string; settings: unknown; ciphertext: string };

export async function verifySender(ctx: ServiceContext, key: string, from: string) {
  const { domains, restricted } = await ctx.resend.domains(key);
  if (!restricted && !domains.some(d => d.verified && d.name === from.split("@")[1])) problem(400, "UNVERIFIED_DOMAIN");
}

// A team key exists in exactly one place. A linked app holds only a sealed
// reference, so removing or rotating the key applies to every app.
async function find(db: PoolClient, org: string, id: string, lock = false) {
  const { rows: [row] } = await db.query<Row>(`select id,settings,ciphertext from milk.team_senders where
    organization_id=$1 and id=$2` + (lock ? " for share nowait" : ""), [org, id]).catch(error => {
    // Deletion locks the sender first and the apps second. Never wait here
    // while holding the app lock if the sender is already being removed.
    if (error.code === "55P03") problem(409, "CONFIG_CHANGED");
    throw error;
  });
  if (!row) problem(404, "SENDER_MISSING");
  return { ...row, settings: identity.parse(row.settings) };
}

export async function linkSender(ctx: ServiceContext, db: PoolClient, binding: Binding, senderId: string) {
  const { settings } = await find(db, binding.organization_id, senderId, true);
  const config = { ...settings, senderId };
  const encrypted = await seal(ctx, binding, "email", config, { senderId });
  if (config.recipients === "members") await expireGuests(db, binding.id);
  await writeConfig(db, binding, "email", config, encrypted);
  return { ok: true };
}

export async function sendingKey(ctx: ServiceContext, db: PoolClient, binding: Binding, config: Stored<"email">) {
  const { senderId } = config.settings;
  if (!senderId) return (await open(ctx, binding, "email", config, privateKey)).key;
  const ref = await open(ctx, binding, "email", config, SenderRefSchema);
  if (ref.senderId !== senderId) problem(503, "DISCONNECTED");
  const org = binding.organization_id;
  const { settings, ciphertext } = await find(db, org, senderId);
  const { from, name, recipients } = config.settings;
  if (settings.from !== from || settings.name !== name || settings.recipients !== recipients) problem(503, "DISCONNECTED");
  try {
    const key = await ctx.vault.open(senderId, purpose, JSON.stringify(settings), ciphertext, org);
    return privateKey.parse({ key }).key;
  } catch {
    problem(503, "DISCONNECTED");
  }
}

export function registerSenders(app: Hono, ctx: ServiceContext, deps: {
  publicOrigin: string; requireActor(c: Context): Promise<Actor>;
}) {
  const store = new MetadataStore(ctx.pool);

  async function handle(c: Context, admin: boolean, work: (session: {
    org: string; actor: string; run: <T>(fn: (db: PoolClient, admin: boolean) => Promise<T>) => Promise<T>;
  }) => Promise<object>) {
    requireBrowser(c, deps.publicOrigin);
    const actor = (await deps.requireActor(c)).id;
    const org = organization(c);
    // Recheck the membership after any remote calls, in the same transaction
    // as the write. Verification never holds a pooled connection.
    const run = <T>(fn: (db: PoolClient, admin: boolean) => Promise<T>) => store.transaction(async db => {
      const { rows: [member] } = await db.query<{ admin: boolean }>(`select is_admin as admin
        from milk.workspace_members where organization_id=$1 and user_id=$2 and not disabled for share`, [org, actor]);
      if (!member || (admin && !member.admin)) problem(403, "FORBIDDEN");
      return fn(db, member.admin);
    });
    try {
      return c.json(await work({ org, actor, run }));
    } catch (error) {
      if (error instanceof ServiceError) fail(error.status, error.code, "Check the sender and your organization settings.");
      throw error;
    }
  }

  function id(c: Context) {
    const result = SenderRefSchema.safeParse({ senderId: param(c, "sender") });
    if (!result.success) problem(400, "INVALID_REQUEST");
    return result.data.senderId;
  }
  async function audit(db: PoolClient, actor: string, org: string, senderId: string, action: string) {
    await db.query(`insert into milk.audit(actor_id,action,details) values ($1,$2,$3)`,
      [actor, "sender." + action, { organizationId: org, senderId }]);
    return { ok: true };
  }
  const encrypt = (org: string, id: string, sender: EmailConfig, key: string) =>
    ctx.vault.seal(id, purpose, JSON.stringify(identity.parse(sender)), key, org);

  app.get(routes.senders.path, c => handle(c, false, ({ org, run }) => run(async (db, admin) => {
    const { rows } = await db.query<{ id: string; settings: unknown; uses: number; attempts: number }>(`select id,settings,
      case when $2::boolean then (select count(*)::int from milk.app_services s
        where s.service='email' and s.ciphertext is not null and s.settings->>'senderId'=t.id::text) end as uses,
      case when $2::boolean then (select coalesce(sum(attempts),0)::int from milk.mail_events e
        where e.sender_id=t.id and e.created_at>=now()-interval '24 hours') end as attempts
      from milk.team_senders t where organization_id=$1 order by settings->>'from'`, [org, admin]);
    return routes.senders.output.parse({ senders: rows.map(row => ({
      ...identity.parse(row.settings), senderId: row.id, ...(admin && { uses: row.uses, attempts: row.attempts }),
    })) });
  })));

  app.post(routes.senderDomains.path, c => handle(c, true, async ({ run }) => {
    await run(async () => {});
    const { key } = await body(c, routes.senderDomains.input);
    return ctx.resend.domains(key);
  }));

  app.post(routes.addSender.path, c => handle(c, true, async ({ org, actor, run }) => {
    await run(async () => {});
    const { key, ...settings } = await body(c, routes.addSender.input);
    await verifySender(ctx, key, settings.from);
    const senderId = randomUUID();
    const encrypted = await encrypt(org, senderId, settings, key);
    return run(async db => {
      await db.query("select pg_advisory_xact_lock(hashtext('milk.senders'),hashtext($1))", [org]);
      const added = await db.query(`insert into milk.team_senders(id, organization_id, settings, ciphertext)
        select $1,$2,$3,$4 where (select count(*) from milk.team_senders where organization_id=$2)<20
        on conflict do nothing`, [senderId, org, settings, encrypted]);
      if (!added.rowCount) problem(409, "SENDER_CONFLICT");
      return audit(db, actor, org, senderId, "add");
    });
  }));

  app.put(routes.rotateSender.path, c => handle(c, true, async ({ org, actor, run }) => {
    const senderId = id(c);
    const { key } = await body(c, routes.rotateSender.input);
    const initial = await run(db => find(db, org, senderId));
    await verifySender(ctx, key, initial.settings.from);
    const encrypted = await encrypt(org, senderId, initial.settings, key);
    return run(async db => {
      const changed = await db.query(`update milk.team_senders set ciphertext=$3,updated_at=now()
        where organization_id=$1 and id=$2 and ciphertext=$4`, [org, senderId, encrypted, initial.ciphertext]);
      if (!changed.rowCount) problem(409, "CONFIG_CHANGED");
      return audit(db, actor, org, senderId, "rotate");
    });
  }));

  app.delete(routes.deleteSender.path, c => handle(c, true, async ({ org, actor, run }) => {
    const senderId = id(c);
    await body(c, routes.deleteSender.input);
    return run(async db => {
      const result = await db.query("delete from milk.team_senders where organization_id=$1 and id=$2", [org, senderId]);
      if (!result.rowCount) problem(404, "SENDER_MISSING");
      const { rows } = await db.query<{ id: string }>(`select a.id from milk.app_services s join milk.apps a on a.id=s.app_id
        where s.service='email' and s.ciphertext is not null and s.settings->>'senderId'=$2 and a.organization_id=$1
        order by a.id for update of a`, [org, senderId]);
      for (const { id } of rows) {
        const revoked = await db.query(`delete from milk.app_services where app_id=$1 and service='email'
          and settings->>'senderId'=$2 and ciphertext is not null`, [id, senderId]);
        if (revoked.rowCount) await expireGuests(db, id);
      }
      return audit(db, actor, org, senderId, "delete");
    });
  }));
}
