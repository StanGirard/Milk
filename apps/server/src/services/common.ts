import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { EmailConfigSchema, StorageSettingsSchema, type EmailConfig, type StorageSettings } from "../../../../packages/core/src/index.js";
import { vault } from "../connections/vault.js";
import type { Scope } from "../runtime/access.js";
import type { ResendProvider } from "./resend.js";
import type { service } from "../connections/service.js";
import type { ExternalApi } from "../integrations/http.js";
import type { BucketCreator, ObjectStore } from "./s3.js";

export type Service = "email" | "storage";
export type Settings = { email: EmailConfig; storage: StorageSettings };
export type ServiceContext = {
  pool: Pool; vault: ReturnType<typeof vault>; resend: ResendProvider; objects: ObjectStore; createBucket: BucketCreator;
  externalApi: ExternalApi; mcp?: ReturnType<typeof service>["runtime"]["shared"]; simulation?: boolean;
};
export type Binding = { id: string; organization_id: string; owner_id: string };
export type Stored<S extends Service> = { settings: Settings[S]; enabled: boolean; ciphertext: string | null; secret_id: string | null };
type Database = Pick<PoolClient, "query">;

export class ServiceError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409 | 413 | 429 | 502 | 503, readonly code: string) {
    super(code);
  }
}
export function problem(status: ServiceError["status"], code: string): never {
  throw new ServiceError(status, code);
}
export function fingerprint(binding: Binding, config: Settings[Service]) {
  return JSON.stringify([binding.owner_id, config]);
}

export async function seal(ctx: ServiceContext, binding: Binding, service: Service, settings: Settings[Service], secret: object) {
  return ctx.vault.seal(binding.id, "service:" + service, fingerprint(binding, settings),
    Buffer.from(JSON.stringify(secret)).toString("base64url"), binding.organization_id);
}

export async function open<T>(ctx: ServiceContext, binding: Binding, service: Service, stored: Stored<Service>, schema: z.ZodType<T>) {
  if (!stored.ciphertext) problem(409, "NOT_CONFIGURED");
  try {
    const encoded = await ctx.vault.open(binding.id, "service:" + service, fingerprint(binding, stored.settings),
      stored.ciphertext, binding.organization_id);
    return schema.parse(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")));
  } catch {
    problem(503, "DISCONNECTED");
  }
}

export async function reference(ctx: ServiceContext, binding: Binding, service: Service, config: Stored<Service>) {
  const { secretId } = await open(ctx, binding, service, config, z.strictObject({ secretId: z.uuid() }));
  if (config.secret_id !== secretId) problem(503, "DISCONNECTED");
  return secretId;
}

export async function stored<S extends Service>(db: Database, appId: string, service: S): Promise<Stored<S> | undefined> {
  const { rows: [row] } = await db.query<{ enabled: boolean; settings: unknown; ciphertext: string | null; secret_id: string | null }>(
    "select settings,enabled,ciphertext,secret_id from milk.app_services where app_id=$1 and service=$2", [appId, service]);
  if (!row) return;
  const schema = service === "email" ? EmailConfigSchema : StorageSettingsSchema;
  return { ...row, settings: schema.parse(row.settings) as Settings[S] };
}

export async function configured<S extends Service>(db: Database, scope: Scope, service: S, lock = false) {
  const { rows: [binding] } = await db.query<Binding>(`
    select id,organization_id,owner_id from milk.apps
    where id=$1 and organization_id=$2 and revision_id=$3 ` + (lock ? "for share" : ""),
    [scope.appId, scope.organizationId ?? "default", scope.revisionId]);
  if (!binding || scope.environment !== "production") problem(409, "STALE_REVISION");
  const config = await stored(db, scope.appId, service);
  if (!config?.enabled) problem(403, "SERVICE_DISABLED");
  return { binding, config };
}

export async function writeConfig(db: Database, app: Binding, service: Service, settings: Settings[Service], encrypted: string | null, secretId?: string) {
  await db.query(`insert into milk.app_services (app_id,service,enabled,settings,ciphertext,secret_id)
    values ($1,$2,true,$3,$4,$5) on conflict(app_id,service) do update set
    enabled=true,settings=excluded.settings,ciphertext=excluded.ciphertext,secret_id=excluded.secret_id,updated_at=now()`,
  [app.id, service, settings, encrypted, secretId ?? null]);
}
