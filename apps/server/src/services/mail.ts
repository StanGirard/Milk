import { createHash, randomUUID } from "node:crypto";
import { ResendKeySchema, type SendEmail } from "../../../../packages/core/src/index.js";
import { MetadataStore } from "../base/index.js";
import { activeMembers } from "../publisher/catalog.js";
import type { Scope } from "../runtime/access.js";
import { sendingKey } from "./senders.js";
import { configured, problem, type ServiceContext } from "./common.js";

export const mailKey = ResendKeySchema.required();
const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
type Attempt = { id: string; state: "sent" | "pending" | "failed"; fingerprint: string; recent: boolean; expired: boolean };

export async function sendEmail(ctx: ServiceContext, scope: Scope, mail: SendEmail, purpose: "app" | "test" | "signin" = "app") {
  if (scope.guestSession) problem(403, "FORBIDDEN");
  if (scope.environment === "preview") return { id: randomUUID(), simulated: true };
  const { appId, actorId } = scope;
  const requestKey = digest(mail.idempotencyKey ?? randomUUID());
  // Serialize only the reservation. Neither network I/O nor provider responses
  // are part of the database transaction. Never store addresses or message bodies.
  const reservation = await new MetadataStore(ctx.pool).transaction(async client => {
    await client.query("select pg_advisory_xact_lock(hashtext('milk.mail'),hashtext($1))", [appId]);
    if (purpose !== "signin" && !(await activeMembers(client, scope.organizationId ?? "default", [actorId])).has(actorId)) problem(403, "FORBIDDEN");
    const { binding, config } = await configured(client, scope, "email", true);
    if (purpose === "signin") {
      if (config.settings.senderId && config.settings.recipients !== "any") problem(403, "RECIPIENT_DENIED");
      const guest = await client.query("select from milk.app_guests where app_id=$1 and user_id=$2 and email=$3 for share",
        [appId, actorId, mail.to]);
      if (!guest.rowCount) problem(403, "FORBIDDEN");
    } else if (actorId !== binding.owner_id) {
      if (purpose === "test") problem(403, "FORBIDDEN");
      const allowed = await client.query(`select from milk.apps a where id=$1 and
        (organization_access or exists(select from milk.app_members where app_id=$1 and user_id=$2))`, [appId, actorId]);
      if (!allowed.rowCount) problem(403, "FORBIDDEN");
    }
    const { from, name, recipients, senderId } = config.settings;
    if (purpose === "test" || (recipients === "members" && purpose === "app")) {
      const member = await client.query(`select from milk.apps a
        join milk.workspace_members w on w.organization_id=a.organization_id and not w.disabled
        join public."user" u on u.id=w.user_id
        left join milk.app_members m on m.app_id=a.id and m.user_id=u.id
        where a.id=$1 and lower(u.email)=$2 and (w.user_id=a.owner_id or m.role is not null or a.organization_access)`,
      [appId, mail.to]);
      if (!member.rowCount) problem(403, "RECIPIENT_DENIED");
    }
    const fingerprint = digest([from, name, mail.to, mail.subject, mail.text, ...(senderId ? [senderId] : [])]);
    const { rows: [prior] } = await client.query<Attempt>(`
      select id,state,fingerprint,updated_at > now()-interval '30 seconds' as recent,
      created_at < now()-interval '23 hours' as expired from milk.mail_events
      where app_id=$1 and actor_id=$2 and request_key=$3 for update`, [appId, actorId, requestKey]);
    if (prior) {
      if (prior.fingerprint !== fingerprint) problem(409, "IDEMPOTENCY_CONFLICT");
      if (prior.state === "sent") return { id: prior.id };
      if (prior.expired) problem(409, "EMAIL_EXPIRED");
      if (prior.state === "pending" && prior.recent) problem(409, "EMAIL_IN_PROGRESS");
    }
    const { rows: [usage] } = await client.query(`select coalesce(sum(attempts),0)::int as daily,
      coalesce(sum(attempts) filter(where actor_id=$2 and updated_at>=now()-interval '1 minute'),0)::int as recent
      from milk.mail_events where app_id=$1 and created_at>=now()-interval '24 hours'`, [appId, actorId]);
    if (usage.daily >= 500 || usage.recent >= 10) problem(429, "EMAIL_QUOTA");
    if (senderId) {
      // An organization sender shares its daily budget across linked apps.
      await client.query("select pg_advisory_xact_lock(hashtext('milk.sender'),hashtext($1))", [senderId]);
      const { rows: [total] } = await client.query(`select coalesce(sum(attempts),0)::int as daily from milk.mail_events
        where sender_id=$1 and created_at>=now()-interval '24 hours'`, [senderId]);
      if (total.daily >= 500) problem(429, "EMAIL_QUOTA");
    }
    const key = await sendingKey(ctx, client, binding, config);
    const { rows: [entry] } = await client.query<{ id: string }>(`
      insert into milk.mail_events (app_id,actor_id,request_key,fingerprint,state,sender_id) values ($1,$2,$3,$4,'pending',$5)
      on conflict (app_id,actor_id,request_key) do update set state='pending',attempts=milk.mail_events.attempts+1,updated_at=now() returning id`,
    [appId, actorId, requestKey, fingerprint, senderId]);
    return { id: entry.id, key, sender: name ? name + " <" + from + ">" : from };
  });
  const { id } = reservation;
  if (reservation.key && reservation.sender) {
    try {
      await ctx.resend.send(reservation.key, id, reservation.sender, mail);
    } catch (error) {
      await ctx.pool.query("update milk.mail_events set state='failed',updated_at=now() where id=$1 and state='pending'", [id]);
      throw error;
    }
    await ctx.pool.query("update milk.mail_events set state='sent',updated_at=now() where id=$1", [id]);
  }
  return { id, simulated: false };
}
