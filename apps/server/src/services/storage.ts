import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  MAX_FILE_BYTES, StoredFileSchema, type Manifest, type PortRequest, type S3Settings,
} from "../../../../packages/core/src/index.js";
import { MetadataStore } from "../base/index.js";
import type { Scope } from "../runtime/access.js";
import { storageKeys } from "./buckets.js";
import { configured, problem, type ServiceContext } from "./common.js";

export const quota = { milk: 64 * 1024 ** 2, s3: 1024 ** 3, preview: 20 * 1024 ** 2 };
type Request = Extract<PortRequest, { op: `storage.${string}` }>;
const checksum = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const signatures = new Map([
  ["image/jpeg", /^ffd8ff/], ["image/png", /^89504e470d0a1a0a/], ["image/gif", /^474946383[79]61/],
  ["image/webp", /^52494646.{8}57454250/], ["image/avif", /^.{8}66747970617669(66|73)/],
  ["application/pdf", /^255044462d/],
]);
const fields = 'id,name,type,size,created_at as "createdAt"';
type FileRow = { id: string; createdAt: Date; name: string; type: string; size: number };
function metadata(row: FileRow) {
  return StoredFileSchema.parse({ id: row.id, name: row.name, type: row.type, size: row.size, createdAt: row.createdAt.toISOString() });
}

async function connection(ctx: ServiceContext, scope: Scope, db: PoolClient, write: boolean) {
  if (scope.environment === "preview") {
    const { rowCount } = await db.query(`select from milk.apps a join milk.revisions r on r.app_id=a.id
      where a.id=$1 and r.id=$2 and r.base_version=a.version and r.id is distinct from a.revision_id
      and not exists(select from milk.activations h where h.app_id=a.id and h.revision_id=r.id) for share of a`,
    [scope.appId, scope.revisionId]);
    if (!rowCount) problem(409, "STALE_REVISION");
    return;
  }
  const { binding, config } = await configured(db, scope, "storage", write);
  if (config.settings.provider === "milk") return;
  const keys = await storageKeys(ctx, db, binding, config);
  return { settings: config.settings as S3Settings, keys };
}

// Reservations survive a process crash between the transaction and the
// remote PUT. Reap only unpublished rows, far beyond the 9 s network limit.
// The caller already holds a share/update lock on the app's configuration.
export async function releaseStaleUploads(db: PoolClient, appId: string) {
  await db.query(`delete from milk.files where app_id=$1 and provider='s3'
    and not ready and created_at < now() - interval '1 hour'`, [appId]);
}

export async function storage(ctx: ServiceContext, scope: Scope, manifest: Manifest, request: Request) {
  const visibility = manifest.services?.storage?.visibility;
  if (!visibility) problem(403, "UNDECLARED_SERVICE");
  const { appId, actorId } = scope;
  const preview = scope.environment === "preview" ? scope.revisionId : null;
  const common = [appId, preview, visibility, actorId];
  const where = `app_id=$1 and preview_id is not distinct from $2 and visibility=$3
    and (visibility='team' or actor_id=$4) and ready`;
  const store = new MetadataStore(ctx.pool);

  if (request.op === "storage.list") {
    const { before, limit = 30, imagesOnly = false } = request.args;
    return store.transaction(async client => {
      await connection(ctx, scope, client, false);
      const { rows } = await client.query<FileRow>(`select ${fields} from milk.files where ${where}
        and ($5::uuid is null or (created_at,id)<(select created_at,id from milk.files where ${where} and id=$5))
        and (not $7::boolean or type like 'image/%')
        order by created_at desc,id desc limit $6`, [...common, before, limit, imagesOnly]);
      return rows.map(metadata);
    });
  }

  if (request.op === "storage.upload") {
    const { type, name, base64 } = request.args;
    const bytes = Buffer.from(base64, "base64");
    if (bytes.length > MAX_FILE_BYTES) problem(413, "FILE_TOO_LARGE");
    if (!bytes.length || bytes.toString("base64") !== base64 ||
        signatures.get(type)?.test(bytes.subarray(0, 12).toString("hex")) === false) problem(400, "INVALID_FILE");
    const id = randomUUID();
    const { item, remote } = await store.transaction(async client => {
      await client.query("select pg_advisory_xact_lock(hashtext('milk.files'),hashtext($1))", [appId]);
      const remote = await connection(ctx, scope, client, true);
      const provider = remote ? "s3" : "milk";
      if (remote) await releaseStaleUploads(client, appId);
      const { rows: [usage] } = await client.query(`select coalesce(sum(size),0) as bytes,count(*) as files
        from milk.files where app_id=$1 and (preview_id is not null)=$2`, [appId, !!preview]);
      if (Number(usage.bytes) + bytes.length > quota[preview ? "preview" : provider] ||
          Number(usage.files) >= 5000) problem(413, "STORAGE_FULL");
      const { rows: [row] } = await client.query<FileRow>(`insert into milk.files
        (app_id,preview_id,visibility,actor_id,id,name,type,size,provider,content,checksum,ready)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning ${fields}`,
      [...common, id, name, type, bytes.length, provider, remote ? null : bytes, checksum(bytes), !remote]);
      return { item: metadata(row), remote };
    });
    if (remote) {
      // Pending files count against quota but are invisible until the PUT succeeds.
      try {
        await ctx.objects(remote.settings, remote.keys, appId, id, "PUT", bytes);
        const result = await ctx.pool.query("update milk.files set ready=true where app_id=$1 and id=$2", [appId, id]);
        if (!result.rowCount) problem(404, "APP_UNAVAILABLE");
      } catch (error) {
        await ctx.pool.query("delete from milk.files where id=$1 and not ready", [id]);
        throw error;
      }
    }
    return item;
  }

  const { id } = request.args;
  const remove = request.op === "storage.remove";
  const { item, remote } = await store.transaction(async client => {
    const remote = await connection(ctx, scope, client, remove);
    const { rows: [item] } = await client.query<FileRow & {
      content: Buffer | null; checksum: string; provider: string;
    }>(`select ${fields},content,checksum,provider from milk.files where ${where} and id=$5
        and (not $6::boolean or actor_id=$4 or exists(select from milk.apps where id=$1 and owner_id=$4))`,
    [...common, id, remove]);
    if (!item) problem(404, "FILE_NOT_FOUND");
    if (item.provider === "s3" && !remote) problem(409, "NOT_CONFIGURED");
    return { item, remote };
  });
  if (remove) {
    if (remote && item.provider === "s3") await ctx.objects(remote.settings, remote.keys, appId, id, "DELETE");
    await ctx.pool.query("delete from milk.files where app_id=$1 and id=$2", [appId, id]);
    return { ok: true };
  }
  const bytes = item.content ?? await ctx.objects(remote!.settings, remote!.keys, appId, id, "GET");
  if (bytes.length !== item.size || checksum(bytes) !== item.checksum) problem(502, "OBJECT_CHANGED");
  return { ...metadata(item), base64: bytes.toString("base64") };
}
