import type { PoolClient } from "pg";
import { parseDocument } from "yaml";
import { ManifestSchema, type DeployInput, type Input } from "../../../../packages/core/src/index.js";
import { definition, revisionSchema } from "../data/validation.js";
import { authorize, type Access } from "./catalog.js";
import { fail } from "./errors.js";

export async function activeSchema(client: PoolClient, app: Access) {
  authorize(app.role, "editor");
  const { rows: [current] } = await client.query(`select db_schema,
      case when db_schema is null then source ->> (manifest #>> '{services,database,schema}') end as file
    from milk.revisions where app_id=$1 and id=$2`, [app.id, app.revision_id]);
  const schema = current.db_schema ? definition(current.db_schema) : current.file ? revisionSchema(current.file) : null;
  return { version: app.version, revisionId: app.revision_id, schema };
}

export async function baseForDraft(client: PoolClient, app: Access, change: Input<"createDraft">) {
  authorize(app.role, "editor");
  if (app.version !== change.version || change.revisionId.includes("\0")) fail(409, "VERSION_CONFLICT", "Refresh this app");
  const { rows: [base] } = await client.query<Pick<DeployInput, "manifest" | "source" | "assets">>(`
    select manifest,source,assets from milk.revisions r where app_id=$1 and id=$2 and
      (id=$3 or (base_version=$4 and not exists(select from milk.activations h where h.app_id=r.app_id and h.revision_id=r.id)))`,
  [app.id, change.revisionId, app.revision_id, change.version]);
  if (!base) fail(409, "VERSION_CONFLICT", "This revision is no longer available");
  return { ...base, appId: app.id };
}

export function prepareDraft(base: Awaited<ReturnType<typeof baseForDraft>>, change: Input<"createDraft">): DeployInput {
  const { source, assets } = base;
  let manifest = base.manifest;
  if (change.email || change.storage || change.api || change.job) {
    // Change only the requested keys and keep the author's comments and layout.
    const doc = parseDocument(Buffer.from(source["milk.yaml"], "base64").toString("utf8"), { logLevel: "error" });
    if (change.email) doc.setIn(["services", "email"], true);
    if (change.storage) doc.setIn(["services", "storage"], change.storage);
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
    const result = ManifestSchema.safeParse(doc.toJS({ maxAliasCount: 0 }));
    if (!result.success) fail(400, "INVALID_MANIFEST", "Check service declarations");
    manifest = result.data;
    source["milk.yaml"] = Buffer.from(doc.toString()).toString("base64");
  }
  return { manifest, source, assets, version: change.version, expectedRevisionId: change.revisionId, mode: "draft" };
}
