import type { Pool, PoolClient } from "pg";
import {
  ApiKeySchema, ResendKeySchema, S3KeysSchema, SecretValueSchema,
  type SecretInfo, type SecretRef, type SecretValue,
} from "../../../../packages/core/src/index.js";
import { problem, type Binding, type ServiceContext } from "../services/common.js";

export type Location = { org: string; appId: string | null; owner: string | null };
export const location = (org: string, app?: Binding | null): Location =>
  ({ org, appId: app?.id ?? null, owner: app?.owner_id ?? null });
type Identity = Pick<SecretInfo, "id" | "name" | "destination" | "kind">;
type Row = Identity & { revision: string; ciphertext: string };

export const resendTarget = "resend";
export const s3Target = (endpoint: string) => "s3:" + endpoint;
const purpose = "milk:secret";

function context(scope: Location, row: Identity) {
  return JSON.stringify([scope.appId, scope.owner, row.name, row.kind, row.destination]);
}

export async function sealValue(ctx: ServiceContext, scope: Location, row: Identity, value: SecretValue) {
  if (ctx.simulation) problem(403, "LOCAL_ONLY");
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return ctx.vault.seal(row.id, purpose, context(scope, row), Buffer.from(text).toString("base64url"), scope.org);
}

async function decryptValue(ctx: ServiceContext, scope: Location, row: Row) {
  try {
    const encoded = await ctx.vault.open(row.id, purpose, context(scope, row), row.ciphertext, scope.org);
    const text = Buffer.from(encoded, "base64url").toString("utf8");
    return SecretValueSchema.parse(row.kind === "text" ? text : JSON.parse(text));
  } catch {
    problem(503, "DISCONNECTED");
  }
}

export async function getSecret(db: Pool | PoolClient, scope: Location, id: string, lock = false) {
  const { rows: [row] } = await db.query<Row>(`select id,name,revision,kind,ciphertext,destination from milk.secrets
    where organization_id=$1 and app_id is not distinct from $2 and id=$3` + (lock ? " for update" : ""),
  [scope.org, scope.appId, id]);
  if (!row) problem(404, "SECRET_MISSING");
  return row;
}

export function accepts(target: string, value: SecretValue) {
  if (target.startsWith("s3:")) {
    if (typeof value === "string") problem(400, "SECRET_TYPE");
    return;
  }
  if (typeof value !== "string" || !ApiKeySchema.safeParse(value).success) problem(400, "SECRET_TYPE");
  if (target === resendTarget && !ResendKeySchema.required().safeParse({ key: value }).success) problem(400, "SECRET_TYPE");
  if (value.startsWith("re_") && target !== resendTarget && !(target.startsWith("http:") && target.endsWith(":https://api.resend.com"))) {
    problem(400, "API_WRONG_DESTINATION");
  }
  if (value.startsWith("xoxb-") && target !== "slack") problem(400, "API_WRONG_DESTINATION");
  if (/^[rs]k_(?:test|live)_/.test(value) && !(target.startsWith("http:") && target.endsWith(":https://api.stripe.com"))) problem(400, "API_WRONG_DESTINATION");
}

// Configuration accepts an explicit revision. Pin even the first provider
// verification before network I/O. Executing a released operation can never
// pin or reassign a secret, and never needs the operator to re-enter it.
export async function material(ctx: ServiceContext, db: Pool | PoolClient, scope: Location,
  source: SecretRef | string, destination: string) {
  const editing = typeof source !== "string";
  const row = await getSecret(db, scope, editing ? source.id : source, editing);
  if (editing && row.revision !== source.revision) problem(409, "CONFIG_CHANGED");
  if (row.destination !== destination && (!editing || row.destination)) problem(409, "SECRET_DESTINATION");
  const value = await decryptValue(ctx, scope, row);
  accepts(destination, value);
  if (!row.destination) {
    const ciphertext = await sealValue(ctx, scope, { ...row, destination }, value);
    await db.query("update milk.secrets set ciphertext=$2,destination=$3 where id=$1", [row.id, ciphertext, destination]);
  }
  return value;
}

export async function namedKey(ctx: ServiceContext, db: Pool | PoolClient, scope: Location, ref: SecretRef | string, target: string) {
  const value = await material(ctx, db, scope, ref, target);
  if (typeof value !== "string") problem(400, "SECRET_TYPE");
  return value;
}

export async function namedPair(ctx: ServiceContext, db: PoolClient, scope: Location, ref: SecretRef | string, endpoint: string) {
  return S3KeysSchema.parse(await material(ctx, db, scope, ref, s3Target(endpoint)));
}

// This projection is shared by the organization inventory and the scoped
// connection picker. Keep it limited to display metadata.
export const secretInfoColumns = `s.id,s.name,s.kind,s.revision,s.updated_at as "updatedAt",
      case when destination like 'mcp:%' then 'MCP · ' || split_part(destination,':',2) else destination end as destination,
      array(select label from (
        select label from milk.integrations where secret_id=s.id
        union all select 'Resend · ' || (settings->>'from') from milk.team_senders where secret_id=s.id
        union all select 'S3 · ' || (settings->>'bucket') from milk.team_buckets where secret_id=s.id
        union all select case when service='email' then 'Resend · ' || (settings->>'from')
          else 'S3 · ' || (settings->>'bucket') end from milk.app_services where secret_id=s.id
      ) refs order by label) as uses`;

export async function secretList(db: PoolClient, org: string, appId: string | null): Promise<SecretInfo[]> {
  const { rows } = await db.query<SecretInfo>(`select ${secretInfoColumns}
    from milk.secrets s where organization_id=$1 and app_id is not distinct from $2 order by name`, [org, appId]);
  return rows.map(row => ({ ...row, updatedAt: new Date(row.updatedAt).toISOString() }));
}
