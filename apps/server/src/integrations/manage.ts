import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { z } from "zod";
import {
  ChangeIntegrationSchema, IntegrationSchema, type Integration, type NewIntegrationSchema,
} from "../../../../packages/core/src/index.js";
import type { App } from "../publisher/catalog.js";
import { problem, type ServiceContext } from "../services/common.js";
import { decrypt, encrypt, resolveTarget, type Binding } from "./binding.js";

export type Session = { db: PoolClient; org: string; actor: string; admin: boolean; browser: boolean };

export async function audit(s: Session, app: App | null, action: string, details: object) {
  await s.db.query("insert into milk.audit(actor_id,app_id,action,details) values ($1,$2,$3,$4)",
    [s.actor, app?.id ?? null, action, { organizationId: s.org, ...details }]);
  return { ok: true };
}

// All connection writers in one org take the same short lock. This includes
// names reserved by paused connections. The same private alias is fine on two
// unrelated apps, but must never override an action in the team catalog.
export async function serialize(s: Session) {
  await s.db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", ["integrations:" + s.org]);
}

async function available(s: Session, id: string, appId: string | null, definition: Integration) {
  const { rows: [scope] } = await s.db.query<{ size: number; conflict: boolean }>(`
    select count(*) filter(where app_id is not distinct from $3)::int as size,
      bool_or(exists(select from jsonb_array_elements(definition->'actions') a where a->>'name'=any($4))) as conflict
    from milk.integrations where organization_id=$1 and id<>$2
      and ($3::text is null or app_id is null or app_id=$3)`,
  [s.org, id, appId, definition.actions.map(a => a.name)]);
  if (scope.conflict) problem(409, "API_NAME_TAKEN");
  if (scope.size >= 24) problem(409, "API_LIMIT");
}

export async function current(s: Session, app: App | null, id: string, revision: string) {
  const { rows: [row] } = await s.db.query<Binding>(`
    select i.*,$4::text as owner_id from milk.integrations i
    where organization_id=$1 and id=$2 and app_id is not distinct from $3 for update`,
  [s.org, id, app?.id ?? null, app?.owner_id ?? null]);
  if (!row) problem(404, "NOT_FOUND");
  if (row.revision !== revision) problem(409, "CONFIG_CHANGED");
  row.definition = IntegrationSchema.parse(row.definition);
  return row;
}

export async function allow(s: Session, app: App, id: string, names: string[]) {
  await s.db.query("delete from milk.api_grants where integration_id=$1 and app_id=$2", [id, app.id]);
  if (!names.length) return;
  await s.db.query(`insert into milk.api_grants(organization_id,integration_id,app_id,name)
    select $1,$2,$3,name from unnest($4::text[]) as grant_names(name)`, [s.org, id, app.id, names]);
}

export async function create(ctx: ServiceContext, s: Session, app: App | null, input: z.infer<typeof NewIntegrationSchema>) {
  const { label, definition, key } = input;
  const id = randomUUID();
  const appId = app?.id ?? null;
  await available(s, id, appId, definition);
  const ciphertext = await encrypt(ctx, {
    id, organization_id: s.org, app_id: appId, owner_id: app?.owner_id ?? null, label, definition, enabled: true,
  }, key, s.db);
  await s.db.query(`insert into milk.integrations(id,organization_id,app_id,label,definition,ciphertext)
    values ($1,$2,$3,$4,$5,$6)`, [id, s.org, appId, label, definition, ciphertext]);
  if (app) await allow(s, app, id, definition.actions.map(a => a.name));
  return audit(s, app, "api.create", { id });
}

function target(definition: Integration) {
  if (definition.kind === "slack") return "slack";
  return definition.kind === "mcp" ? definition.connector : definition.auth + ":" + definition.origin;
}

export async function change(ctx: ServiceContext, s: Session, app: App | null, row: Binding,
  input: z.infer<typeof ChangeIntegrationSchema>) {
  const { id } = row;
  let ciphertext = row.ciphertext;
  const definition = input.definition ?? row.definition;
  const changed = JSON.stringify(definition) !== JSON.stringify(row.definition);
  if (changed) {
    await available(s, id, row.app_id, definition);
    if (!input.key && target(definition) !== target(row.definition)) problem(400, "API_KEY_REQUIRED");
  }
  if (input.key || changed) {
    let key = input.key;
    if (!key) {
      const { url } = await resolveTarget(ctx, s.org, row.definition, s.db);
      key = await decrypt(ctx, row, url);
    }
    ciphertext = await encrypt(ctx, { ...row, definition }, key, s.db);
  }
  if (changed) {
    // Preserve only previously approved actions whose entire contract and
    // destination are unchanged. Adding an action never grants it implicitly.
    const retain = target(definition) !== target(row.definition) ? [] :
      definition.actions.filter(a => row.definition.actions.some(b => JSON.stringify(a) === JSON.stringify(b)));
    await s.db.query("delete from milk.api_grants where integration_id=$1 and not (name=any($2))",
      [id, retain.map(a => a.name)]);
    if (app) await allow(s, app, id, definition.actions.map(a => a.name));
  }
  const enabled = input.enabled ?? row.enabled;
  await s.db.query(`update milk.integrations set definition=$2,ciphertext=$3,enabled=$4,
    revision=gen_random_uuid(),updated_at=now() where id=$1`, [id, definition, ciphertext, enabled]);
  return audit(s, app, "api.update", { id, enabled, changed, rotated: !!input.key });
}
