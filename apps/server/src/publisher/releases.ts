import { cover } from "./cover.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { activateExchanges, jobContract, recipe } from "../exchanges/contracts.js";
import { contracts, recorded, remember, type Contracts } from "../integrations/contracts.js";
import type { ServiceContext } from "../services/common.js";
import type { PoolClient } from "pg";
import { analyze, blockers } from "../../../../packages/core/src/analyze.js";
import type {
  DatabaseSchema, DeployResult, Diagnostic, Manifest, SchedulePolicy,
} from "../../../../packages/core/src/index.js";
import type { ProvisionDatabase, StoredRevision } from "../base/index.js";
import { install, publishedSchedules } from "../jobs/install.js";
import { archiveHash, database, validateArchive } from "./archive.js";
import { fail } from "./errors.js";
import { access, authorize, hidden, live, type Access } from "./catalog.js";

type Project = Pick<StoredRevision, "manifest" | "source">;
type Context = {
  client: PoolClient;
  actor: string;
  via?: "browser" | "token";
  organizationId: string;
  publicOrigin: string;
  provisionDatabase: ProvisionDatabase;
  simulatedApis?: boolean;
  schedules?: SchedulePolicy;
  mcp?: ServiceContext["mcp"];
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
  for (const [name, job] of Object.entries(manifest.services?.jobs ?? {})) {
    items.add("job " + name + " " + job.cron + " " + (job.timezone ?? "UTC") + " " + job.action.type + " " + job.action.table);
  }
  for (const [name, operation] of Object.entries(manifest.services?.exports ?? {})) {
    items.add("export " + name + " " + operation.type + " " + operation.table);
  }
  for (const [name, operation] of Object.entries(manifest.services?.imports ?? {})) {
    items.add("import " + name + " " + operation.type + " " + operation.operation +
      (operation.interactive ? " interactive" : "") + (operation.scheduled ? " scheduled" : ""));
  }
  for (const name of manifest.services?.api ?? []) items.add("api " + name);
  if (manifest.services?.email) items.add("email send");
  if (manifest.services?.storage) items.add("storage " + manifest.services.storage.visibility);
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

export function changes(previous: Project | undefined, manifest: Manifest, db?: DatabaseSchema, preview = false) {
  const before = previous
    ? permissions(previous.manifest, database(previous.manifest, previous.source)?.schema)
    : new Set<string>();
  const after = permissions(manifest, db);
  const removed = [...before].filter(item => !after.has(item));
  // Disabling the entire service revokes access without changing the physical schema.
  if (preview && db && removed.some(item => /^(table|column) /.test(item))) {
    fail(409, "INCOMPATIBLE_SCHEMA", "Database changes must be additive");
  }
  const modified = Object.entries(manifest.services?.jobs ?? {}).flatMap(([name, job]) => {
    const old = previous?.manifest.services?.jobs?.[name];
    const binding = jobContract(job, manifest.services?.imports);
    return old && (!isDeepStrictEqual(old, job) || jobContract(old, previous?.manifest.services?.imports) !== binding)
      ? ["~ job " + name + " schedule or action changed"] : [];
  });
  for (const [name, operation] of Object.entries(manifest.services?.exports ?? {})) {
    const old = previous?.manifest.services?.exports?.[name];
    if (old && !isDeepStrictEqual(recipe(old), recipe(operation))) modified.push("~ export " + name + " grants revoked");
  }
  for (const [name, operation] of Object.entries(manifest.services?.imports ?? {})) {
    const old = previous?.manifest.services?.imports?.[name];
    if (old && old.contract !== operation.contract) modified.push("~ import " + name + " contract changed");
  }
  return [
    ...modified.sort(),
    ...removed.sort().map(item => "- " + item),
    ...[...after].filter(item => !before.has(item)).sort().map(item => "+ " + item),
  ];
}

function result(origin: string, slug: string, revisionId: string, version: number,
                preview: boolean, changes: string[]): DeployResult {
  const path = "/apps/" + slug + (preview ? "/preview/" + revisionId : "");
  return { slug, revisionId, version, preview, changes, url: new URL(path, origin).href };
}

async function checkContracts(ctx: Context, appId: string, project: Project & { assets: StoredRevision["assets"] },
  diagnostics: Diagnostic[], revisionId?: string) {
  const required = project.manifest.services?.api;
  if (!required?.length || ctx.simulatedApis) return { diagnostics, known: new Map() as Contracts };
  const known = await contracts(ctx, ctx.client, ctx.organizationId, appId, required, true);
  const old = revisionId ? await recorded(ctx.client, appId, revisionId) : new Map<string, string>();
  for (const [name, entry] of known) {
    if (old.has(name) && old.get(name) !== entry.fingerprint) {
      fail(409, "API_CONTRACT_CHANGED", name + " changed since review. Check its current contract and save a new draft.");
    }
  }
  // An author may ask for access before an integration exists. Validate
  // again with the actual contracts, including during a later promotion.
  const schema = database(project.manifest, project.source)?.schema;
  return { known, diagnostics: analyze(project, schema, [...known.values()].map(item => item.signature)) };
}

async function publish(ctx: Context, action: Action, appId: string, release: DeployResult,
                       db: ReturnType<typeof database>, digest: string, manifest: Manifest, known: Contracts,
                       shares: boolean) {
  const { client, actor } = ctx;
  const { revisionId, version, preview } = release;
  // A declaration is a request. Only an explicit grant on this app ID
  // enables a live call. Local development renders synthetic fixtures.
  const required = manifest.services?.api;
  if (!preview && required?.length && !ctx.simulatedApis) {
    const { rows } = await client.query<{ name: string }>(`select g.name from milk.api_grants g
      join milk.integrations i on i.id=g.integration_id and i.organization_id=g.organization_id and i.enabled
      where g.organization_id=$1 and g.app_id=$2 and g.name=any($3)
        and (i.app_id is null or i.app_id=$2) for share of g,i`, [ctx.organizationId, appId, required]);
    const missing = required.filter(name => !known.get(name)?.enabled || !rows.some(row => row.name === name));
    if (missing.length) fail(409, "API_NOT_CONNECTED", "Missing API access for " + missing.join(", ") +
      ". Save a draft, then authorize the actions in " + ctx.publicOrigin + "/studio/" + manifest.app + "#api");
  }
  if (!preview && !ctx.simulatedApis && (manifest.services?.imports || shares)) {
    await activateExchanges(client, appId, manifest, db?.schema);
  }
  await remember(client, appId, revisionId, known);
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
    const schedules = await install(client, appId, manifest.services, {
      policy: action === "rollback" ? "paused" : ctx.schedules, contracts: known, simulation: ctx.simulatedApis,
    });
    if (ctx.schedules) release.schedules = schedules;
    // Every open draft becomes stale on activation. Its simulated files have
    // no production counterpart, including on the very first promotion.
    await client.query(`update milk.environments e set retired_at=now() from milk.revisions r
      where e.app_id=$1 and e.environment='preview' and e.retired_at is null
      and e.revision_id=r.id and r.app_id=$1 and r.base_version=$2`, [appId, version - 1]);
    await client.query("delete from milk.files where app_id=$1 and preview_id is not null", [appId]);
    await client.query(`insert into milk.activations(app_id,version,revision_id,actor_id)
      values ($1,$2,$3,$4)`, [appId, version, revisionId, actor]);
  }
  await client.query(`insert into milk.audit(app_id,actor_id,action,details) values ($1,$2,$3,$4)`,
    [appId, actor, action, { revisionId, version, sha256: digest, via: ctx.via,
      ...(release.schedules?.length && { schedules: release.schedules.map(({ name, reason }) => ({ name, reason })) }),
    }]);
  return release;
}

function requireWorkingBuild(diagnostics: Diagnostic[]) {
  const issues = blockers(diagnostics);
  if (issues) fail(400, "CHECKS_FAILED", issues + "\nFix these errors or save a draft with mode=draft.");
}

async function point(client: PoolClient, id: string, revision: string, manifest: Manifest, draft: boolean) {
  await client.query(`update milk.apps set revision_id=case when $5 then null else $2 end,
    draft_id=case when $5 then $2 else null end, version=version+case when $5 then 0 else 1 end,
    name=$3, description=$4, updated_at=clock_timestamp() where id=$1`,
    [id, revision, manifest.name ?? manifest.app, manifest.description ?? "", draft]);
}

export async function deploy(ctx: Context, archive: ReturnType<typeof validateArchive>, diagnostics: Diagnostic[]) {
  const { client, actor } = ctx;
  const { input, digest, db } = archive;
  const { manifest, source, assets } = input;
  const preview = input.mode === "draft" || input.preview === true;
  const slug = manifest.app;
  const revisionId = randomUUID();
  const base = input.version ?? 0;
  let appId: string;
  let previous: Project | undefined;
  if (input.version !== undefined) {
    const app = await access(client, actor, ctx.organizationId, slug, true);
    authorize(app.role, preview ? "editor" : "owner");
    if (app.version !== base) conflict();
    if (input.expectedRevisionId && input.expectedRevisionId !== app.revision_id) {
      // An explicit proposal can be edited even after another draft is
      // submitted. Never substitute a different app at a reused address.
      const current = await client.query(`select from milk.revisions r where app_id=$1 and id=$2 and base_version=$3
        and exists(select from milk.open_previews p where p.id=r.id)`,
      [app.id, input.expectedRevisionId, base]);
      if (!current.rowCount) conflict();
    }
    appId = app.id;
    if (app.version) previous = await live(client, app);
  } else {
    appId = randomUUID();
    const created = await client.query(`insert into milk.apps(id,slug,name,description,owner_id,revision_id,organization_id,version,draft_id)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (slug) do nothing`,
    [appId, slug, manifest.name ?? slug, manifest.description ?? "", actor, preview ? null : revisionId,
      ctx.organizationId, preview ? 0 : 1, preview ? revisionId : null]);
    if (!created.rowCount) fail(409, "SLUG_TAKEN", "This app address is unavailable. Choose a different slug.");
  }
  const checked = await checkContracts(ctx, appId, input, diagnostics);
  diagnostics = checked.diagnostics;
  if (!preview) requireWorkingBuild(diagnostics);
  const diff = changes(previous, manifest, db?.schema, !!previous);
  const hasCover = !!cover({ png: assets["milk-cover.png"], webp: assets["milk-cover.webp"] });
  await client.query(`insert into milk.revisions(id,app_id,author_id,base_version,manifest,source,assets,changes,diagnostics,has_cover,db_schema)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
  [revisionId, appId, actor, base, manifest, source, assets, JSON.stringify(diff), JSON.stringify(diagnostics), hasCover, db?.schema ?? null]);
  const release = result(ctx.publicOrigin, slug, revisionId, preview ? base : base + 1, preview, diff);
  if (input.mode) release.diagnostics = diagnostics;
  await publish(ctx, preview ? "preview" : "deploy", appId, release, db, digest, manifest, checked.known,
    !!previous?.manifest.services?.exports);
  if (input.version !== undefined && (!preview || !base)) await point(client, appId, revisionId, manifest, preview);
  return release;
}

async function revisionForOwner({ client, actor, organizationId }: Context, revisionId: string) {
  const { rows: [target] } = await client.query<{ slug: string }>(`select a.slug from milk.apps a
    join milk.revisions r on a.id=r.app_id where r.id=$1 and a.organization_id=$2`, [revisionId, organizationId]);
  if (!target) hidden();
  const app = await access(client, actor, organizationId, target.slug, true);
  authorize(app.role, "owner");
  return app;
}

type Candidate = Project & Pick<StoredRevision, "assets" | "changes" | "baseVersion"> & {
  activated: boolean; shares: boolean; diagnostics: Diagnostic[] | null;
};

async function candidate(client: PoolClient, app: Access, id: string) {
  const { rows: [revision] } = await client.query<Candidate>(`select manifest,source,assets,changes,diagnostics,
    base_version as "baseVersion", exists(select from milk.app_exchanges where source_id=$1) as shares,
    exists(select from milk.activations where app_id=$1 and revision_id=$2)
    as activated from milk.revisions where app_id=$1 and id=$2 and not exists(select from milk.dismissals where revision_id=$2)`, [app.id, id]);
  if (!revision) hidden();
  return revision;
}

export async function activate(ctx: Context, action: "promote" | "rollback", id: string, version: number,
  expectedShareId?: string | null) {
  const { client, publicOrigin } = ctx;
  const app = await revisionForOwner(ctx, id);
  const revision = await candidate(client, app, id);
  if (action === "promote") {
    if (revision.baseVersion !== version) conflict();
    // Only replay the immediate approval of this exact proposal.
    if (app.revision_id === id && app.version === version + 1) {
      const published = result(publicOrigin, app.slug, id, app.version, false, revision.changes);
      if (ctx.schedules) published.schedules = await publishedSchedules(client, app.id);
      return published;
    }
    if (revision.activated) conflict();
  } else if (!revision.activated || app.revision_id === id) conflict();
  if (app.version !== version) conflict();

  // The visitor grant can change without a new release. publicAccess holds
  // the same app lock and rotates the id on any password or column change.
  if (expectedShareId !== undefined) {
    const { rows: [grant] } = await client.query<{ share_id: string }>(
      "select share_id from milk.visitor_grants where app_id=$1", [app.id]);
    if ((grant?.share_id ?? null) !== expectedShareId) conflict();
  }

  const { manifest, source } = revision;
  const db = database(manifest, source);
  const checked = await checkContracts(ctx, app.id, revision, revision.diagnostics ?? analyze(revision, db?.schema), id);
  if (action === "promote" || manifest.services?.api?.length || manifest.services?.imports || manifest.services?.exports) {
    requireWorkingBuild(checked.diagnostics);
  }
  const diff = action === "rollback"
    ? changes(await live(client, app), manifest, db?.schema)
    : revision.changes;
  const release = result(publicOrigin, app.slug, id, version + 1, false, diff);
  const published = await publish(ctx, action, app.id, release, db, archiveHash(revision), manifest, checked.known, revision.shares);
  await point(client, app.id, id, manifest, false);
  return published;
}
