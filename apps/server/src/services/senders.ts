import { randomUUID } from "node:crypto";
import type { Context, Hono } from "hono";
import type { PoolClient } from "pg";
import {
  EmailConfigSchema, ResendKeySchema, SenderRefSchema, routes, type EmailConfig,
} from "../../../../packages/core/src/index.js";
import { body, param } from "../auth/http.js";
import { listResources, permitted, setAccess } from "./sharing.js";
import { teamResource, type TeamDependencies } from "./team.js";
import { location, namedKey, resendTarget } from "../secrets/values.js";
import { expireGuests } from "../guests/session.js";
import { open, problem, reference, seal, writeConfig, type Binding, type ServiceContext, type Stored } from "./common.js";

const privateKey = ResendKeySchema.required();
const identity = EmailConfigSchema.omit({ senderId: true });
const purpose = "resend:team";
type Row = { id: string; settings: unknown; ciphertext: string; secret_id: string | null };

export async function verifySender(ctx: ServiceContext, key: string, from: string) {
  const { domains, restricted } = await ctx.resend.domains(key);
  if (!restricted && !domains.some(d => d.verified && d.name === from.split("@")[1])) problem(400, "UNVERIFIED_DOMAIN");
}

// A team key exists in exactly one place. A linked app holds only a sealed
// reference, so removing or rotating the key applies to every app.
async function find(db: PoolClient, org: string, id: string, appId?: string, lock = false) {
  const { rows: [row] } = await db.query<Row>(`select id,settings,ciphertext,secret_id from milk.team_senders t
    where organization_id=$1 and id=$2 and ($3::text is null or ${permitted("sender", "$3")})` + (lock ? " for share nowait" : ""), [org, id, appId ?? null]).catch(error => {
    // Deletion locks the sender first and the apps second. Never wait here
    // while holding the app lock if the sender is already being removed.
    if (error.code === "55P03") problem(409, "CONFIG_CHANGED");
    throw error;
  });
  if (!row) problem(404, "SENDER_MISSING");
  return { ...row, settings: identity.parse(row.settings) };
}

export async function linkSender(ctx: ServiceContext, db: PoolClient, binding: Binding, senderId: string) {
  const { settings } = await find(db, binding.organization_id, senderId, binding.id, true);
  const config = { ...settings, senderId };
  const encrypted = await seal(ctx, binding, "email", config, { senderId });
  if (config.recipients === "members") await expireGuests(db, binding.id);
  await writeConfig(db, binding, "email", config, encrypted);
  return { ok: true };
}

export async function sendingKey(ctx: ServiceContext, db: PoolClient, binding: Binding, config: Stored<"email">) {
  const { senderId } = config.settings;
  if (config.secret_id) {
    const id = await reference(ctx, binding, "email", config);
    return namedKey(ctx, db, location(binding.organization_id, binding), id, resendTarget);
  }
  if (!senderId) return (await open(ctx, binding, "email", config, privateKey)).key;
  const ref = await open(ctx, binding, "email", config, SenderRefSchema);
  if (ref.senderId !== senderId) problem(503, "DISCONNECTED");
  const org = binding.organization_id;
  const { settings, ciphertext, secret_id } = await find(db, org, senderId, binding.id);
  const { from, name, recipients } = config.settings;
  if (settings.from !== from || settings.name !== name || settings.recipients !== recipients) problem(503, "DISCONNECTED");
  try {
    const key = await ctx.vault.open(senderId, secret_id ? purpose + ":ref" : purpose, JSON.stringify(settings), ciphertext, org);
    if (secret_id) {
      if (key !== secret_id) problem(503, "DISCONNECTED");
      return await namedKey(ctx, db, location(org), secret_id, resendTarget);
    }
    return privateKey.parse({ key }).key;
  } catch {
    problem(503, "DISCONNECTED");
  }
}

export function registerSenders(app: Hono, ctx: ServiceContext, deps: TeamDependencies) {
  const handle = teamResource(ctx, deps);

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
  const encrypt = (org: string, id: string, sender: EmailConfig, key: string, secretId?: string) =>
    ctx.vault.seal(id, secretId ? purpose + ":ref" : purpose, JSON.stringify(identity.parse(sender)), secretId ?? key, org);

  app.get(routes.senders.path, c => handle(c, false, ({ org, actor, run }) => run(async (db, admin) => {
    const { projects, items } = await listResources(c, db, "sender", org, actor, admin);
    return routes.senders.output.parse({ projects, senders: items.map(row => ({
      ...identity.parse(row.settings), senderId: row.id, ...row.details, ...(admin && { attempts: row.attempts }),
    })) });
  })));

  app.put(routes.grantSender.path, c => handle(c, true, async ({ org, actor, run }) => {
    const senderId = id(c);
    const { allowed, revision } = await body(c, routes.grantSender.input);
    return run(async db => {
      await setAccess(db, "sender", org, senderId, allowed, revision);
      return audit(db, actor, org, senderId, "access");
    });
  }));

  app.post(routes.senderDomains.path, c => handle(c, true, async ({ org, run }) => {
    await run(async () => {});
    const input = await body(c, routes.senderDomains.input);
    const key = "secret" in input ? await run(db => namedKey(ctx, db, location(org), input.secret, resendTarget)) : input.key;
    return ctx.resend.domains(key);
  }));

  app.post(routes.addSender.path, c => handle(c, true, async ({ org, actor, run }) => {
    await run(async () => {});
    const input = await body(c, routes.addSender.input);
    const { from, name, recipients } = input;
    const settings = { from, name, recipients };
    const secret = "secret" in input ? input.secret : undefined;
    const key = "secret" in input ? await run(db => namedKey(ctx, db, location(org), input.secret, resendTarget)) : input.key;
    await verifySender(ctx, key, settings.from);
    const senderId = randomUUID();
    const encrypted = await encrypt(org, senderId, settings, key, secret?.id);
    return run(async db => {
      if (secret) await namedKey(ctx, db, location(org), secret, resendTarget);
      await db.query("select pg_advisory_xact_lock(hashtext('milk.senders'),hashtext($1))", [org]);
      const added = await db.query(`insert into milk.team_senders(id, organization_id, settings, ciphertext, secret_id)
        select $1,$2,$3,$4,$5 where (select count(*) from milk.team_senders where organization_id=$2)<20
        on conflict do nothing`, [senderId, org, settings, encrypted, secret?.id ?? null]);
      if (!added.rowCount) problem(409, "SENDER_CONFLICT");
      if (input.allowed) await setAccess(db, "sender", org, senderId, input.allowed);
      return audit(db, actor, org, senderId, "add");
    });
  }));

  app.put(routes.rotateSender.path, c => handle(c, true, async ({ org, actor, run }) => {
    const senderId = id(c);
    const input = await body(c, routes.rotateSender.input);
    const secret = "secret" in input ? input.secret : undefined;
    const initial = await run(db => find(db, org, senderId));
    const key = "secret" in input ? await run(db => namedKey(ctx, db, location(org), input.secret, resendTarget)) : input.key;
    await verifySender(ctx, key, initial.settings.from);
    const encrypted = await encrypt(org, senderId, initial.settings, key, secret?.id);
    return run(async db => {
      if (secret) await namedKey(ctx, db, location(org), secret, resendTarget);
      const changed = await db.query(`update milk.team_senders set ciphertext=$3,secret_id=$5,updated_at=now()
        where organization_id=$1 and id=$2 and ciphertext=$4`, [org, senderId, encrypted, initial.ciphertext, secret?.id ?? null]);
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
