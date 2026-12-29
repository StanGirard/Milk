import type { PoolClient } from "pg";
import { parseDocument } from "yaml";
import { ManifestSchema, appFixture, type DeployInput, type Input, type Files } from "../../../../packages/core/src/index.js";
import { jsonObject } from "../../../../packages/core/src/records.js";
import { definition, revisionSchema } from "../data/validation.js";
import { authorize, type Access } from "./catalog.js";
import { fail } from "./errors.js";
import { applyCard } from "./cards.js";
import { applySchemaChange } from "./schema-change.js";
import { migrationPlan } from "../../../../packages/core/src/migration.js";

export async function activeSchema(client: PoolClient, app: Access) {
  authorize(app.role, "editor");
  const { rows: [current] } = await client.query(`select db_schema,
      case when db_schema is null then source ->> (manifest #>> '{services,database,schema}') end as file
    from milk.revisions where app_id=$1 and id=$2`, [app.id, app.revision_id]);
  const schema = current.db_schema ? definition(current.db_schema) : current.file ? revisionSchema(current.file) : null;
  return { version: app.version, revisionId: app.revision_id, schema };
}

export async function planSchema(client: PoolClient, app: Access, input: Input<"schemaPlan">) {
  const current = await activeSchema(client, app);
  if (!input.schema) return migrationPlan(current);
  const { rows: [live] } = await client.query(
    "select definition from milk.environments where app_id=$1 and environment='production'", [app.id]);
  return migrationPlan(current, definition(input.schema), live && definition(live.definition));
}

export async function baseForDraft(client: PoolClient, app: Access, change: Pick<Input<"createDraft">, "version" | "revisionId">,
  indexOnly = false) {
  authorize(app.role, "editor");
  if (app.version !== change.version || change.revisionId.includes("\0")) fail(409, "VERSION_CONFLICT", "Refresh this app");
  const { rows: [base] } = await client.query<Pick<DeployInput, "manifest" | "source" | "assets">>(`
    select manifest,${indexOnly ? `
      jsonb_build_object(rtrim(manifest->>'frontend','/') || '/index.html',
        source ->> (rtrim(manifest->>'frontend','/') || '/index.html')) as source,
      jsonb_build_object('index.html',assets->>'index.html') as assets` : "source,assets"}
    from milk.revisions r where app_id=$1 and id=$2 and
      (id=$3 or (base_version=$4 and exists(select from milk.open_previews p where p.id=r.id)))`,
  [app.id, change.revisionId, app.revision_id, change.version]);
  if (!base) fail(409, "VERSION_CONFLICT", "This revision is no longer available");
  return { ...base, appId: app.id };
}

function updateSample(files: Files, frontend: string, action: NonNullable<Input<"createDraft">["importAction"]>) {
  const { name, definition, sample } = action;
  const path = "milk/fixtures.json";
  if (!sample && (definition || !Object.hasOwn(files, path))) return;
  if (path.startsWith(frontend.replace(/\/$/, "") + "/") || (sample && (!definition || !appFixture(definition, sample)))) {
    fail(400, "APP_FIXTURE_INVALID", "Select an isolated example matching the operation.");
  }
  try {
    const data = files[path] ? jsonObject.parse(JSON.parse(Buffer.from(files[path], "base64").toString("utf8"))) : {};
    const apps = data.$apps === undefined ? {} : jsonObject.parse(data.$apps);
    if (!sample && !Object.hasOwn(apps, name)) return;
    if (sample) apps[name] = sample;
    else delete apps[name];
    const result = Buffer.from(JSON.stringify({ ...data, $apps: apps }, null, 2) + "\n");
    if (result.length > 256 * 1024) throw Error();
    files[path] = result.toString("base64");
  } catch {
    fail(400, "APP_FIXTURE_INVALID", "Check milk/fixtures.json.");
  }
}

export function prepareDraft(base: Awaited<ReturnType<typeof baseForDraft>>, change: Input<"createDraft">): DeployInput {
  const { source, assets } = base;
  let manifest = base.manifest;
  if (change.schemaChange) manifest = applySchemaChange(change.schemaChange, source, manifest);
  if (change.email || change.storage || change.api || change.job || change.exportAction || change.importAction) {
    // Change only the requested keys and keep the author's comments and layout.
    const doc = parseDocument(Buffer.from(source["milk.yaml"], "base64").toString("utf8"), { logLevel: "error" });
    if (change.email) doc.setIn(["services", "email"], true);
    if (change.storage) doc.setIn(["services", "storage"], { visibility: change.storage.visibility });
    if (change.api) {
      const current = manifest.services?.api ?? [];
      if (!current.includes(change.api)) doc.setIn(["services", "api"], [...current, change.api]);
    }
    if (change.job) {
      const { name, definition } = change.job;
      const path = ["services", "jobs", name];
      if (definition) doc.setIn(path, definition);
      else if (!doc.deleteIn(path)) fail(409, "JOB_NOT_FOUND", "Missing job");
    }
    for (const [section, action] of [["exports", change.exportAction], ["imports", change.importAction]] as const) {
      if (!action) continue;
      const path = ["services", section, action.name];
      if (action.definition) doc.setIn(path, action.definition);
      else if (!doc.deleteIn(path)) fail(409, "CONFIG_CHANGED", "Missing operation");
      else if (Object.keys(manifest.services?.[section] ?? {}).length === 1) doc.deleteIn(["services", section]);
    }
    if (change.importAction) {
      applyCard(base, change.importAction);
      updateSample(source, manifest.frontend, change.importAction);
    }
    const result = ManifestSchema.safeParse(doc.toJS({ maxAliasCount: 0 }));
    if (!result.success) fail(400, "INVALID_MANIFEST", "Check service declarations");
    manifest = result.data;
    source["milk.yaml"] = Buffer.from(doc.toString()).toString("base64");
  }
  return { manifest, source, assets, version: change.version, expectedRevisionId: change.revisionId, mode: "draft" };
}
