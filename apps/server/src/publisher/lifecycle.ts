import type { PoolClient } from "pg";
import { dropDatabase, dropStalePreviews } from "../data/drop.js";
import { withdraw } from "../exchanges/contracts.js";
import { access, activeMembers, authorize, hidden, locate, standsIn, type App } from "./catalog.js";
import { fail } from "./errors.js";

// Authorize deletion and transfer. The row lock serializes them with every
// deploy, promotion, rollback and grant, which then find no app. A repeated
// call within one request must still see the same app behind the slug.
export async function control(client: PoolClient, actor: string, organizationId: string, slug: string, id?: string) {
  const app = await locate(client, organizationId, slug, true);
  if (id !== undefined && app.id !== id) hidden();
  if (!await standsIn(client, app, actor)) {
    authorize((await access(client, actor, organizationId, slug, true)).role, "owner");
  }
  return app;
}

const record = (client: PoolClient, app: App, actor: string, action: string, details: object) =>
  client.query("insert into milk.audit(app_id,actor_id,action,details) values ($1,$2,$3,$4)",
    [app.id, actor, action, details]);

export async function transfer(client: PoolClient, app: App, actor: string, target: string) {
  const previous = app.owner_id;
  if (target === previous) fail(400, "ALREADY_OWNER", "This member already owns the app");
  const active = await activeMembers(client, app.organization_id, [previous, target]);
  if (!active.has(target)) fail(404, "MEMBER_NOT_FOUND", "Choose an active member of this organization");
  // A transfer never lends the previous owner's provider credentials.
  await client.query(`update milk.app_services set enabled=false,ciphertext=null,secret_id=null,updated_at=now()
    where app_id=$1 and ciphertext is not null`, [app.id]);
  await client.query(`with removed as (
    delete from milk.variable_grants where app_id=$1 returning organization_id,name
  ) update milk.team_variables v set revision=gen_random_uuid()
    from removed g where v.organization_id=g.organization_id and v.name=g.name`, [app.id]);
  await client.query("delete from milk.public_apps where app_id=$1", [app.id]);
  await client.query("delete from milk.protected_apps where app_id=$1", [app.id]);
  await client.query("delete from milk.app_guests where app_id=$1", [app.id]);
  await client.query("delete from milk.api_grants where app_id=$1", [app.id]);
  await withdraw(client, app.id, "all");
  await client.query("delete from milk.service_grants where app_id=$1", [app.id]);
  await client.query("delete from milk.integrations where app_id=$1", [app.id]);
  await client.query("delete from milk.secrets where app_id=$1", [app.id]);
  await client.query("update milk.jobs set enabled=false,next_run=null,claim=null,claim_until=null where app_id=$1", [app.id]);
  await client.query("update milk.apps set owner_id=$2 where id=$1", [app.id, target]);
  await client.query("delete from milk.app_members where app_id=$1 and user_id=$2", [app.id, target]);
  if (active.has(previous)) {
    await client.query(`insert into milk.app_members(app_id,user_id,role) values ($1,$2,'editor')
      on conflict (app_id,user_id) do update set role=excluded.role`, [app.id, previous]);
  }
  await record(client, app, actor, "owner.transfer", { from: previous, to: target });
  return { ok: true } as const;
}

// Returns the app ID while old previews remain to be released in another
// transaction. Everything that can still be opened goes in the last one.
export async function remove(client: PoolClient, app: App, actor: string) {
  try {
    if (await dropStalePreviews(client, app.id)) return app.id;
    await dropDatabase(client, app.id);
  } catch {
    fail(503, "DELETE_FAILED", "The app database could not be removed. The app is unchanged.");
  }
  await client.query("select set_config('milk.deleting_app', $1, true)", [app.id]);
  for (const table of ["app_domains", "favorites", "app_members", "activations", "revisions"]) {
    await client.query(`delete from milk.${table} where app_id=$1`, [app.id]);
  }
  await withdraw(client, app.id, "all");
  await client.query("delete from milk.apps where id=$1", [app.id]);
  await record(client, app, actor, "app.delete", { slug: app.slug, version: app.version, ownerId: app.owner_id });
}
