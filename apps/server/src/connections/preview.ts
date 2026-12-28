import type { Pool } from "pg";
import { ManifestSchema, type ConnectionCall } from "../../../../packages/core/src/index.js";
import { jsonObject } from "../../../../packages/core/src/records.js";
import { checkPayload, crispyId, projectCrispy, validator, type ApprovedTool } from "./contracts.js";
import { fail } from "./errors.js";
import type { CallContext } from "./service.js";

export function granted(manifest: unknown, slug: string, call: ConnectionCall) {
  const parsed = ManifestSchema.parse(manifest);
  if (parsed.app !== slug || !parsed.connections || !Object.hasOwn(parsed.connections, call.alias)) {
    fail("TOOL_DENIED");
  }
  const grant = parsed.connections[call.alias];
  if (grant.identity !== "viewer" || !grant.allow.includes(call.tool)) fail("TOOL_DENIED");
  return grant.connector;
}

// This path has no transport or vault. Read only the selected source entry,
// never a live revision, an old preview or a credential-bearing relation.
export async function preview(
  pool: Pool, { appId, revisionId, actorId, organizationId = "default", call }: CallContext,
  tools: (id: string) => Promise<ApprovedTool[]>,
) {
  const { rows } = await pool.query<{ manifest: unknown; slug: string; fixture: string | null }>(`
    SELECT a.slug,r.manifest,r.source->>'milk/fixtures.json' AS fixture
    FROM milk.apps a
    JOIN milk.revisions r ON r.app_id=a.id AND r.base_version=a.version
    JOIN milk.workspace_members w ON w.organization_id=a.organization_id AND w.user_id=$3 AND NOT w.disabled
    LEFT JOIN milk.app_members m ON m.app_id=a.id AND m.user_id=w.user_id
    WHERE a.organization_id=$4 AND a.id=$1 AND r.id=$2 AND a.revision_id IS DISTINCT FROM r.id
      AND (a.owner_id=w.user_id OR m.role='editor')
      AND NOT EXISTS (SELECT FROM milk.activations h WHERE h.app_id=a.id AND h.revision_id=r.id)
    `, [appId, revisionId, actorId, organizationId]);
  try {
    const { fixture, manifest, slug } = rows[0] ?? fail("PREVIEW_DENIED");
    if (!fixture || fixture.length > 349528) fail("PREVIEW_DENIED");
    const id = granted(manifest, slug, call);
    const tool = (await tools(id)).find(t => t.name === call.tool);
    if (!tool || !validator(tool.inputSchema)(call.input)) fail("PREVIEW_DENIED");
    const bytes = Buffer.from(fixture, "base64");
    if (bytes.length > 256 * 1024 || bytes.toString("base64") !== fixture) fail("PREVIEW_DENIED");
    const data = jsonObject.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)));
    checkPayload(data);
    const entries = jsonObject.parse(data[call.alias]);
    if (!Object.hasOwn(entries, call.tool)) fail("PREVIEW_DENIED");
    const output = entries[call.tool];
    if (tool.outputSchema && !validator(tool.outputSchema)(output)) fail("PREVIEW_DENIED");
    return id === crispyId ? projectCrispy(output) : output;
  } catch {
    fail("PREVIEW_DENIED");
  }
}
