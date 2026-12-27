import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type {
  DatabaseSchema, DeployResult, Manifest,
} from "../../../../packages/core/src/index.js";
import type { ProvisionDatabase, StoredRevision } from "../base/index.js";
import { archiveHash, database, validateArchive } from "./archive.js";
import { fail } from "./errors.js";
import { access, authorize, hidden, live, type Access } from "./catalog.js";

type Project = Pick<StoredRevision, "manifest" | "source">;
type Context = {
  client: PoolClient;
  actor: string;
  organizationId: string;
  publicOrigin: string;
  provisionDatabase: ProvisionDatabase;
};
type Action = "deploy" | "preview" | "promote" | "rollback";

function conflict(): never {
  fail(409, "VERSION_CONFLICT", "The live version or revision state has changed");
}

function permissions(manifest: Manifest, db?: DatabaseSchema) {
  const items = new Set<string>();
  for (const [alias, recipe] of Object.entries(manifest.connections ?? {})) {
    for (const tool of recipe.allow) items.add(`connector ${alias} ${recipe.connector} ${recipe.identity} ${tool}`);
  }
  if (db) {
    items.add("database");
    for (const [table, definition] of Object.entries(db.tables)) {
      items.add(`table ${table} ${definition.visibility}`);
      for (const [column, type] of Object.entries(definition.columns)) {
        items.add(`column ${table}.${column} ${type}`);
      }
    }
  }
  return items;
}

function changes(previous: Project | undefined, manifest: Manifest, db?: DatabaseSchema, preview = false) {
  const before = previous
    ? permissions(previous.manifest, database(previous.manifest, previous.source)?.schema)
    : new Set<string>();
  const after = permissions(manifest, db);
  const removed = [...before].filter(item => !after.has(item));
  // Disabling the entire service revokes access without changing the physical schema.
  if (preview && db && removed.some(item => /^(table|column) /.test(item))) {
    fail(409, "INCOMPATIBLE_SCHEMA", "Database changes must be additive");
  }
  return [
    ...removed.sort().map(item => "- " + item),
    ...[...after].filter(item => !before.has(item)).sort().map(item => "+ " + item),
  ];
}

function result(origin: string, slug: string, revisionId: string, version: number,
                preview: boolean, changes: string[]): DeployResult {
  const path = "/apps/" + slug + (preview ? "/preview/" + revisionId : "");
  return { slug, revisionId, version, preview, changes, url: new URL(path, origin).href };
}

async function publish(ctx: Context, action: Action, appId: string, release: DeployResult,
                       db: ReturnType<typeof database>, digest: string) {
  const { client, actor } = ctx;
  const { revisionId, version, preview } = release;
  if (db) {
    try {
      await ctx.provisionDatabase(client, {
        appId, environment: preview ? "preview" : "production", actorId: actor, revisionId,
        schema: db.schema,
        ...(preview && db.seed !== undefined ? { seed: db.seed } : {}),
      });
    } catch (error) {
      const status = error instanceof Error && "status" in error ? error.status : undefined;
      if (status === 400) fail(400, "INVALID_DATA", "Invalid database definition or seed");
      if (status === 409) fail(409, "INCOMPATIBLE_SCHEMA", "Incompatible database revision");
      fail(503, "PROVISION_FAILED", "Database provisioning failed");
    }
  }
  if (!preview) {
    await client.query(`insert into milk.activations(app_id,version,revision_id,actor_id)
      values ($1,$2,$3,$4)`, [appId, version, revisionId, actor]);
  }
  await client.query(`insert into milk.audit(app_id,actor_id,action,details) values ($1,$2,$3,$4)`,
    [appId, actor, action, { revisionId, version, sha256: digest }]);
  return release;
}

export async function deploy(ctx: Context, archive: ReturnType<typeof validateArchive>) {
  const { client, actor } = ctx;
  const { input, digest, db } = archive;
  const { manifest, preview = false, source, assets } = input;
  const slug = manifest.app;
  const revisionId = randomUUID();
  let appId: string;
  let previous: Project | undefined;
  if (preview) {
    const app = await access(client, actor, ctx.organizationId, slug, true);
    authorize(app.role, "editor");
    if (app.version !== input.version) conflict();
    appId = app.id;
    previous = await live(client, app);
  } else {
    appId = randomUUID();
    const created = await client.query(`insert into milk.apps(id,slug,name,description,owner_id,revision_id,organization_id)
      values ($1,$2,$3,$4,$5,$6,$7) on conflict (slug) do nothing`,
    [appId, slug, manifest.name ?? slug, manifest.description ?? "", actor, revisionId, ctx.organizationId]);
    if (!created.rowCount) fail(409, "SLUG_TAKEN", "This app address is unavailable. Choose a different slug.");
  }
  const diff = changes(previous, manifest, db?.schema, preview);
  await client.query(`insert into milk.revisions(id,app_id,author_id,base_version,manifest,source,assets,changes)
    values ($1,$2,$3,$4,$5,$6,$7,$8)`,
  [revisionId, appId, actor, input.version ?? 0, manifest, source, assets, JSON.stringify(diff)]);
  const release = result(ctx.publicOrigin, slug, revisionId, input.version ?? 1, preview, diff);
  return publish(ctx, preview ? "preview" : "deploy", appId, release, db, digest);
}

async function revisionForOwner({ client, actor, organizationId }: Context, revisionId: string) {
  const { rows: [target] } = await client.query<{ slug: string }>(`select a.slug from milk.apps a
    join milk.revisions r on a.id=r.app_id where r.id=$1 and a.organization_id=$2`, [revisionId, organizationId]);
  if (!target) hidden();
  const app = await access(client, actor, organizationId, target.slug, true);
  authorize(app.role, "owner");
  return app;
}

type Candidate = Project & Pick<StoredRevision, "assets" | "changes" | "baseVersion"> & { activated: boolean };

async function candidate(client: PoolClient, app: Access, id: string) {
  const { rows: [revision] } = await client.query<Candidate>(`select manifest,source,assets,changes,
    base_version as "baseVersion", exists(select from milk.activations where app_id=$1 and revision_id=$2)
    as activated from milk.revisions where app_id=$1 and id=$2`, [app.id, id]);
  if (!revision) hidden();
  return revision;
}

export async function activate(ctx: Context, action: "promote" | "rollback", id: string, version: number) {
  const { client, publicOrigin } = ctx;
  const app = await revisionForOwner(ctx, id);
  const revision = await candidate(client, app, id);
  if (action === "promote") {
    if (revision.baseVersion !== version) conflict();
    // Only replay the immediate approval of this exact proposal.
    if (app.revision_id === id && app.version === version + 1) {
      return result(publicOrigin, app.slug, id, app.version, false, revision.changes);
    }
    if (revision.activated) conflict();
  } else if (!revision.activated || app.revision_id === id) conflict();
  if (app.version !== version) conflict();

  const { manifest, source } = revision;
  const db = database(manifest, source);
  const diff = action === "rollback"
    ? changes(await live(client, app), manifest, db?.schema)
    : revision.changes;
  const release = result(publicOrigin, app.slug, id, version + 1, false, diff);
  const published = await publish(ctx, action, app.id, release, db, archiveHash(revision));
  await client.query(`update milk.apps set revision_id=$2, version=version+1, name=$3,
    description=$4, updated_at=clock_timestamp() where id=$1`,
  [app.id, id, manifest.name ?? app.slug, manifest.description ?? ""]);
  return published;
}
