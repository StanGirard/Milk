import { escapeIdentifier as quote } from "pg";
import type { ProvisionDatabase } from "../../../apps/server/src/base/index.js";
import { provisionDatabase as provision } from "../../../apps/server/src/data/index.js";
import { validateSeed } from "../../../apps/server/src/data/validation.js";
import { crispy, crispyId, validator, projectCrispy, checkPayload } from "../../../apps/server/src/connections/contracts.js";
import { fail } from "../../../apps/server/src/connections/errors.js";
import { granted } from "../../../apps/server/src/connections/preview.js";
import type { Hono } from "hono";
import { mount, type ConnectionOptions } from "../../../apps/server/src/connections/routes.js";
import type { CallContext } from "../../../apps/server/src/connections/index.js";
import { jsonObject } from "../../core/src/records.js";

export { ConnectionError } from "../../../apps/server/src/connections/errors.js";
export { DataError } from "../../../apps/server/src/data/index.js";

// Publisher stores the immutable revision before provisioning, under the
// app lock. Only initialize the first live environment in this local DB.
export const provisionDatabase: ProvisionDatabase = async (client, request) => {
  const { environment, appId, revisionId, actorId, schema } = request;
  if (environment === "preview") return provision(client, request);
  const { rows: [first] } = await client.query(`
    SELECT source ->> (manifest #>> '{services,database,seed}') AS seed
    FROM milk.revisions WHERE app_id=$1 AND id=$2 AND NOT EXISTS (
      SELECT FROM milk.environments WHERE app_id=$1 AND environment='production')`, [appId, revisionId]);
  await provision(client, request);
  if (first?.seed == null) return;
  const seed = validateSeed(schema, JSON.parse(Buffer.from(first.seed, "base64").toString()));
  const { rows: [target] } = await client.query(`
    SELECT schema_name FROM milk.environments WHERE app_id=$1 AND revision_id=$2
      AND environment='production'`, [appId, revisionId]);
  for (const [table, rows] of Object.entries(seed)) {
    if (!rows.length) continue;
    const path = quote(target.schema_name) + "." + quote(table);
    const keys = [...new Set(rows.flatMap(row => Object.keys(row)))].map(quote).join(", ");
    await client.query(`INSERT INTO ${path} (user_id, ${keys})
      SELECT $1, ${keys} FROM jsonb_populate_recordset(NULL::${path}, $2::jsonb)`,
    [actorId, JSON.stringify(rows)]);
  }
};

// No network transport, discovery or upstream credentials, even for admins.
// Preview retains all of the platform's own immutable revision checks.
export function registerConnections(app: Hono, options: ConnectionOptions) {
  const api = mount(app, { ...options, crispyUrl: undefined }, () => fail("UNAVAILABLE"));
  return { ...api, async call(context: CallContext) {
    if (context.environment === "preview") return api.call(context);
    const { appId, revisionId, actorId, call } = context;
    const { rows: [row] } = await options.pool.query(`
      SELECT a.slug,r.manifest,r.source->>'milk/fixtures.json' AS fixture
      FROM milk.apps a JOIN milk.revisions r ON r.app_id=a.id AND r.id=a.revision_id
      JOIN milk.workspace_members w ON w.user_id=$3 AND NOT w.disabled
      LEFT JOIN milk.app_members m ON m.app_id=a.id AND m.user_id=w.user_id
      WHERE a.id=$1 AND r.id=$2 AND (a.owner_id=w.user_id OR m.role='editor')`,
    [appId, revisionId, actorId]);
    if (!row) fail("FORBIDDEN");
    if (granted(row.manifest, row.slug, call) !== crispyId || call.tool !== crispy.name) fail("TOOL_DENIED");
    if (Buffer.byteLength(JSON.stringify(call.input)) > 65536 || !validator(crispy.inputSchema)(call.input)) {
      fail("INVALID_REQUEST");
    }
    if (!row.fixture) fail("DISCONNECTED");
    try {
      const bytes = Buffer.from(row.fixture, "base64");
      if (bytes.length > 256 * 1024) fail("INVALID_RESPONSE");
      const data = jsonObject.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)));
      checkPayload(data);
      const output = jsonObject.parse(data[call.alias])[call.tool];
      if (!crispy.outputSchema || !validator(crispy.outputSchema)(output)) fail("INVALID_RESPONSE");
      return projectCrispy(output);
    } catch {
      fail("INVALID_RESPONSE");
    }
  } };
}
