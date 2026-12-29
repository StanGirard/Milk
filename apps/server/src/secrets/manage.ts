import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  EmailConfigSchema, IntegrationSchema, S3SettingsSchema, type SecretValue,
} from "../../../../packages/core/src/index.js";
import { hasArchiveCredential } from "../../../../packages/core/src/credential.js";
import { bearer } from "../connections/vault.js";
import { audit, type Session } from "../integrations/manage.js";
import { changedAccount, verifyProvider } from "../integrations/verify.js";
import type { App } from "../publisher/catalog.js";
import { verifyBucket } from "../services/buckets.js";
import { problem, type ServiceContext } from "../services/common.js";
import { verifySender } from "../services/senders.js";
import { accepts, getSecret, location, sealValue } from "./values.js";

const kind = (value: SecretValue): "text" | "s3" => typeof value === "string" ? "text" : "s3";

export async function createSecret(ctx: ServiceContext, s: Session, app: App | null, name: string, value: SecretValue, returnRef = false) {
  const scope = location(s.org, app);
  const row = { id: randomUUID(), kind: kind(value), name, destination: null };
  if (hasArchiveCredential("secrets.json", name) || name === value) problem(400, "SECRET_NAME");
  const ciphertext = await sealValue(ctx, scope, row, value);
  const result = await s.db.query<{ revision: string }>(`insert into milk.secrets(id,organization_id,app_id,name,kind,ciphertext)
    select $1,$2,$3,$4,$5,$6 where (select count(*) from milk.secrets
      where organization_id=$2 and app_id is not distinct from $3)<64
      and not exists(select from milk.variables where app_id=$3 and name=$4)
      and ($3::text is not null or not exists(select from milk.team_variables where organization_id=$2 and name=$4))
    on conflict do nothing returning revision`, [row.id, s.org, scope.appId, name, row.kind, ciphertext]);
  if (!result.rowCount) problem(409, "SECRET_CONFLICT");
  await audit(s, app, "secret.create", { id: row.id });
  return { ok: true, ...(returnRef && { secret: { id: row.id, revision: result.rows[0].revision } }) };
}

type Use = { id: string; type: "email" | "storage" | "api"; settings: unknown; account: string | null; version: string };
async function links(db: PoolClient, id: string) {
  const { rows } = await db.query<Use>(`
    select id::text, 'api' as type, definition as settings,account_id as account,revision::text as version
      from milk.integrations where secret_id=$1
    union all select id::text,'email',settings,null,updated_at::text from milk.team_senders where secret_id=$1
    union all select id::text,'storage',settings,null,updated_at::text from milk.team_buckets where secret_id=$1
    union all select app_id,service,settings,null,updated_at::text from milk.app_services where secret_id=$1
    order by 1,2`, [id]);
  return rows;
}

async function current(s: Session, app: App | null, id: string, revision: string) {
  const row = await getSecret(s.db, location(s.org, app), id, true);
  if (revision !== row.revision) problem(409, "CONFIG_CHANGED");
  return row;
}

export async function removeSecret(s: Session, app: App | null, id: string, revision: string) {
  await current(s, app, id, revision);
  if ((await links(s.db, id)).length) problem(409, "SECRET_IN_USE");
  await s.db.query("delete from milk.secrets where id=$1", [id]);
  return audit(s, app, "secret.delete", { id });
}

type Request = { revision: string; value: SecretValue; confirmAccountChange?: boolean };

// Re-read the same destinations after external checks. A failed provider
// check, a new link or a concurrent rotation keeps the old value intact.
export function rotation(ctx: ServiceContext, id: string) {
  let snapshot: string;
  const accounts = new Map<string, { account: string | null; switched: boolean }>();
  async function inspect(s: Session, app: App | null, { revision, value }: Request) {
    const row = await current(s, app, id, revision);
    if (row.kind !== kind(value)) problem(400, "SECRET_TYPE");
    if (row.name === value) problem(400, "SECRET_NAME");
    if (row.destination) accepts(row.destination, value);
    const uses = await links(s.db, id);
    return { row, uses, state: JSON.stringify([row.destination, uses]) };
  }
  return {
    async prepare(s: Session, app: App | null, input: Request) {
      const { value } = input;
      const { uses, state } = await inspect(s, app, input);
      snapshot = state;
      return async () => {
        for (const use of uses) {
          if (use.type === "api" && typeof value === "string") {
            const definition = IntegrationSchema.parse(use.settings);
            if (definition.kind === "mcp" && !bearer.safeParse(value).success) problem(400, "SECRET_TYPE");
            if (JSON.stringify(definition).includes(value)) problem(400, "API_SENSITIVE_SETTING");
            const account = await verifyProvider(ctx, definition, value);
            accounts.set(use.id, { account, switched: changedAccount(use.account, account, input.confirmAccountChange) });
          } else if (use.type === "email" && typeof value === "string") {
            await verifySender(ctx, value, EmailConfigSchema.parse(use.settings).from);
          } else if (use.type === "storage" && typeof value !== "string") {
            await verifyBucket(ctx, S3SettingsSchema.parse(use.settings), value,
              app ? app.id : "check-" + use.id);
          } else problem(400, "SECRET_TYPE");
        }
      };
    },
    async apply(s: Session, app: App | null, input: Request) {
      const { row, state } = await inspect(s, app, input);
      if (state !== snapshot) problem(409, "CONFIG_CHANGED");
      const ciphertext = await sealValue(ctx, location(s.org, app), row, input.value);
      await s.db.query(`update milk.secrets set ciphertext=$2,revision=gen_random_uuid(),updated_at=now()
        where id=$1`, [id, ciphertext]);
      for (const [service, { account, switched }] of accounts) {
        if (switched && !app) await s.db.query("delete from milk.api_grants where integration_id=$1", [service]);
        await s.db.query(`update milk.integrations set account_id=$2,revision=gen_random_uuid(),updated_at=now()
          where id=$1`, [service, account]);
      }
      return audit(s, app, "secret.rotate", { id, switched: [...accounts.values()].some(entry => entry.switched) });
    },
  };
}
