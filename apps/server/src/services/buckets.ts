import { randomBytes, randomUUID } from "node:crypto";
import type { Context, Hono } from "hono";
import type { PoolClient } from "pg";
import {
  awsEndpoint, BucketRefSchema, S3KeysSchema, S3SettingsSchema, routes, type S3Keys, type S3Settings,
} from "../../../../packages/core/src/index.js";
import { body, param } from "../auth/http.js";
import { endpoint } from "../connections/network.js";
import { access, authorize } from "../publisher/catalog.js";
import { location, namedPair } from "../secrets/values.js";
import { open, problem, reference, type Binding, type ServiceContext, type Stored } from "./common.js";
import { listResources, permitted, setAccess } from "./sharing.js";
import { teamResource, type TeamDependencies } from "./team.js";

const purpose = "s3:team";
type Row = { id: string; settings: S3Settings; ciphertext: string; secret_id: string | null };

export async function verifyBucket(ctx: ServiceContext, settings: S3Settings, keys: S3Keys, prefix: string) {
  try { endpoint(settings.endpoint); } catch { problem(400, "INVALID_ENDPOINT"); }
  // Exercise precisely the three required operations, without bucket-wide List.
  const id = randomUUID();
  const test = randomBytes(32);
  await ctx.objects(settings, keys, prefix, id, "PUT", test);
  try {
    const actual = await ctx.objects(settings, keys, prefix, id, "GET");
    if (!actual.equals(test)) problem(400, "S3_ACCESS");
  } finally {
    await ctx.objects(settings, keys, prefix, id, "DELETE");
  }
}

export async function findBucket(db: PoolClient, org: string, id: string, appId?: string, lock = false) {
  const { rows: [row] } = await db.query<Row>(`select id,settings,ciphertext,secret_id from milk.team_buckets t
    where organization_id=$1 and id=$2 and ($3::text is null or ${permitted("bucket", "$3")})` + (lock ? " for share nowait" : ""), [org, id, appId ?? null]).catch(error => {
    if (error.code === "55P03") problem(409, "CONFIG_CHANGED");
    throw error;
  });
  if (!row) problem(404, "BUCKET_MISSING");
  return { ...row, settings: S3SettingsSchema.parse(row.settings) };
}

export async function storageKeys(ctx: ServiceContext, db: PoolClient, app: Binding, config: Stored<"storage">) {
  const settings = config.settings;
  if (settings.provider !== "s3") problem(409, "NOT_CONFIGURED");
  const { bucketId, ...identity } = settings;
  if (config.secret_id) {
    const id = await reference(ctx, app, "storage", config);
    return namedPair(ctx, db, location(app.organization_id, app), id, identity.endpoint);
  }
  if (!bucketId) return open(ctx, app, "storage", config, S3KeysSchema);
  const ref = await open(ctx, app, "storage", config, BucketRefSchema);
  if (ref.bucketId !== bucketId) problem(503, "DISCONNECTED");
  const org = app.organization_id;
  const row = await findBucket(db, org, bucketId, app.id);
  const context = JSON.stringify(row.settings);
  if (context !== JSON.stringify(identity)) problem(503, "DISCONNECTED");
  try {
    const value = await ctx.vault.open(bucketId, row.secret_id ? purpose + ":ref" : purpose, context, row.ciphertext, org);
    if (row.secret_id) {
      if (value !== row.secret_id) problem(503, "DISCONNECTED");
      return await namedPair(ctx, db, location(org), row.secret_id, identity.endpoint);
    }
    return S3KeysSchema.parse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
  } catch {
    problem(503, "DISCONNECTED");
  }
}

export function registerBuckets(app: Hono, ctx: ServiceContext, deps: TeamDependencies) {
  const handle = teamResource(ctx, deps);
  function id(c: Context) {
    const parsed = BucketRefSchema.safeParse({ bucketId: param(c, "bucket") });
    if (!parsed.success) problem(400, "INVALID_REQUEST");
    return parsed.data.bucketId;
  }
  async function audit(db: PoolClient, actor: string, org: string, bucketId: string, action: string) {
    await db.query("insert into milk.audit(actor_id,action,details) values ($1,$2,$3)",
      [actor, "bucket." + action, { organizationId: org, bucketId }]);
    return { ok: true };
  }
  const encrypt = (org: string, bucketId: string, settings: S3Settings, keys: S3Keys, secretId?: string) =>
    ctx.vault.seal(bucketId, secretId ? purpose + ":ref" : purpose, JSON.stringify(S3SettingsSchema.parse(settings)),
      secretId ?? Buffer.from(JSON.stringify(keys)).toString("base64url"), org);

  app.get(routes.buckets.path, c => handle(c, false, ({ org, actor, run }) => run(async (db, admin) => {
    const { projects, items } = await listResources(c, db, "bucket", org, actor, admin);
    return routes.buckets.output.parse({ projects, buckets: items.map(row => ({
      ...S3SettingsSchema.parse(row.settings), bucketId: row.id, ...row.details,
    })) });
  })));

  app.put(routes.grantBucket.path, c => handle(c, true, async ({ org, actor, run }) => {
    const bucketId = id(c);
    const { allowed, revision } = await body(c, routes.grantBucket.input);
    return run(async db => {
      await setAccess(db, "bucket", org, bucketId, allowed, revision);
      return audit(db, actor, org, bucketId, "access");
    });
  }));

  // External creation is deliberately separate from attachment. Retrying
  // verification or changing a project's grants must never create a bucket.
  app.post(routes.provisionBucket.path, c => handle(c, false, async ({ org, actor, run }) => {
    if (ctx.simulation) problem(403, "LOCAL_ONLY");
    const input = await body(c, routes.provisionBucket.input);
    const { bucket, region } = input;
    const endpoint = awsEndpoint(region);
    const keys = await run(async (db, admin) => {
      const project = input.app ? await access(db, actor, org, input.app) : undefined;
      if (project) {
        authorize(project.role, "owner");
        const storage = await db.query("select 1 from milk.files where app_id=$1 and provider='s3' limit 1", [project.id]);
        if (storage.rowCount) problem(409, "BUCKET_IN_USE");
      } else {
        if (!admin) problem(403, "FORBIDDEN");
        const { rows } = await db.query("select 1 from milk.team_buckets where organization_id=$1 offset 19 limit 1", [org]);
        if (rows.length) problem(409, "BUCKET_CONFLICT");
      }
      const pair = "secret" in input ? await namedPair(ctx, db, location(org, project), input.secret, endpoint)
        : { accessKeyId: input.accessKeyId, secretAccessKey: input.secretAccessKey };
      await audit(db, actor, org, bucket, "provision.request");
      return pair;
    });
    await ctx.createBucket({ provider: "s3", bucket, region, endpoint }, keys);
    return { ok: true };
  }));

  app.post(routes.addBucket.path, c => handle(c, true, async ({ org, actor, run }) => {
    await run(async () => {});
    const input = await body(c, routes.addBucket.input);
    const { provider, endpoint, bucket, region } = input;
    const settings = { provider, endpoint, bucket, region };
    const secret = "secret" in input ? input.secret : undefined;
    const keys = "secret" in input ? await run(db => namedPair(ctx, db, location(org), input.secret, endpoint))
      : { accessKeyId: input.accessKeyId, secretAccessKey: input.secretAccessKey };
    const bucketId = randomUUID();
    await verifyBucket(ctx, settings, keys, "check-" + bucketId);
    const encrypted = await encrypt(org, bucketId, settings, keys, secret?.id);
    return run(async db => {
      if (secret) await namedPair(ctx, db, location(org), secret, endpoint);
      await db.query("select pg_advisory_xact_lock(hashtext('milk.buckets'),hashtext($1))", [org]);
      const added = await db.query(`insert into milk.team_buckets(id,organization_id,settings,ciphertext,secret_id)
        select $1,$2,$3,$4,$5 where (select count(*) from milk.team_buckets where organization_id=$2)<20
        on conflict do nothing`, [bucketId, org, settings, encrypted, secret?.id ?? null]);
      if (!added.rowCount) problem(409, "BUCKET_CONFLICT");
      if (input.allowed) await setAccess(db, "bucket", org, bucketId, input.allowed);
      return audit(db, actor, org, bucketId, "add");
    });
  }));

  app.put(routes.rotateBucket.path, c => handle(c, true, async ({ org, actor, run }) => {
    const bucketId = id(c);
    const input = await body(c, routes.rotateBucket.input);
    const secret = "secret" in input ? input.secret : undefined;
    const initial = await run(db => findBucket(db, org, bucketId));
    const keys = "secret" in input ? await run(db => namedPair(ctx, db, location(org), input.secret, initial.settings.endpoint)) : input;
    await verifyBucket(ctx, initial.settings, keys, "check-" + bucketId);
    const encrypted = await encrypt(org, bucketId, initial.settings, keys, secret?.id);
    return run(async db => {
      if (secret) await namedPair(ctx, db, location(org), secret, initial.settings.endpoint);
      const changed = await db.query(`update milk.team_buckets set ciphertext=$3,secret_id=$5,updated_at=now()
        where organization_id=$1 and id=$2 and ciphertext=$4`, [org, bucketId, encrypted, initial.ciphertext, secret?.id ?? null]);
      if (!changed.rowCount) problem(409, "CONFIG_CHANGED");
      return audit(db, actor, org, bucketId, "rotate");
    });
  }));

  app.delete(routes.deleteBucket.path, c => handle(c, true, async ({ org, actor, run }) => {
    const bucketId = id(c);
    await body(c, routes.deleteBucket.input);
    return run(async db => {
      const removed = await db.query("delete from milk.team_buckets where organization_id=$1 and id=$2", [org, bucketId]);
      if (!removed.rowCount) problem(404, "BUCKET_MISSING");
      // Leave the physical bucket binding intact. Existing files can only
      // be reattached to this same destination, with fresh credentials.
      await db.query(`update milk.app_services s set enabled=false,ciphertext=null,updated_at=now()
        from milk.apps a where s.app_id=a.id and s.service='storage' and s.settings->>'bucketId'=$2
          and a.organization_id=$1 and s.ciphertext is not null`, [org, bucketId]);
      return audit(db, actor, org, bucketId, "delete");
    });
  }));
}
