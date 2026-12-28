import type { Pool, PoolClient } from "pg";
import { IntegrationSchema, type ApiCall, type Manifest } from "../../../../packages/core/src/index.js";
import { jsonObject, jsonValue } from "../../../../packages/core/src/records.js";
import { hasArchiveCredential } from "../../../../packages/core/src/credential.js";
import { MetadataStore } from "../base/index.js";
import { checkPayload } from "../connections/contracts.js";
import type { Scope } from "../runtime/access.js";
import { problem, type ServiceContext } from "../services/common.js";
import { decrypt, resolveTarget, type Binding } from "./binding.js";
import { message, notifySlack } from "./slack.js";
import { validateInput } from "./http.js";

// The local player calls a "production" revision in its own scratch database.
// This path deliberately has no dependency on an integration, grant or key.
async function fixture(pool: Pool, scope: Scope, group: "$env" | "$api", name: string) {
  const { rows: [row] } = await pool.query<{ fixture: string | null }>(`
    select r.source->>'milk/fixtures.json' as fixture from milk.apps a
    join milk.revisions r on r.app_id=a.id and r.id=$2
    where a.id=$1 and a.organization_id=$3 and
      (case when $4 then r.base_version=a.version and not exists
        (select from milk.activations h where h.app_id=a.id and h.revision_id=r.id)
        else r.id=a.revision_id end)`,
  [scope.appId, scope.revisionId, scope.organizationId ?? "default", scope.environment === "preview"]);
  if (!row?.fixture || row.fixture.length > 349528) return;
  try {
    const bytes = Buffer.from(row.fixture, "base64");
    if (bytes.length > 256 * 1024 || bytes.toString("base64") !== row.fixture) return;
    const data = jsonObject.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)));
    const mock = jsonObject.parse(data[group]);
    checkPayload(mock);
    if (Object.hasOwn(mock, name)) return mock[name];
  } catch {
    return;
  }
}

export async function readVariable(ctx: ServiceContext, scope: Scope, name: string) {
  const preview = ctx.simulation || scope.environment === "preview";
  const { rows: [row] } = await ctx.pool.query<{ value: string | null }>(`
    select case when $4 then v.preview_value else v.value end as value
    from milk.variables v join milk.apps a on a.id=v.app_id
    where v.app_id=$1 and v.name=$2 and a.organization_id=$3 and ($4 or a.revision_id=$5)`,
  [scope.appId, name, scope.organizationId ?? "default", preview, scope.revisionId]);
  if (row?.value != null || !preview) return row?.value ?? null;
  const mock = await fixture(ctx.pool, scope, "$env", name);
  return typeof mock === "string" && mock.length <= 4096 ? mock : null;
}

// Re-evaluate the exact effective principal and the active revision at each
// external boundary, including after a long-running request or an MCP change.
async function authorized(db: Pool | PoolClient, scope: Scope, name: string) {
  const { rows: [row] } = await db.query<Binding>(`
    select i.*, case when i.app_id is not null then a.owner_id end owner_id
    from milk.apps a join milk.api_grants g on g.organization_id=a.organization_id and g.app_id=a.id
    join milk.integrations i on g.integration_id=i.id and i.organization_id=a.organization_id
    join milk.workspace_members w on w.organization_id=a.organization_id and w.user_id=$3 and not w.disabled
    join milk.workspace_members o on o.organization_id=a.organization_id and o.user_id=a.owner_id and not o.disabled
    where a.id=$1 and a.revision_id=$2 and a.organization_id=$4 and g.name=$5 and i.enabled
      and (i.app_id is null or i.app_id=a.id)
      and (a.owner_id=w.user_id or a.organization_access or
        exists (select from milk.app_members m where m.user_id=w.user_id and m.app_id=a.id))`,
  [scope.appId, scope.revisionId, scope.actorId, scope.organizationId ?? "default", name]);
  if (!row) problem(403, "API_NOT_CONNECTED");
  row.definition = IntegrationSchema.parse(row.definition);
  return row;
}

async function reserve(ctx: ServiceContext, id: string, scope: Scope) {
  return new MetadataStore(ctx.pool).transaction(async db => {
    await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", ["api:" + id]);
    await db.query("delete from milk.api_events where integration_id=$1 and created_at<now()-interval '24 hours'", [id]);
    const { rows: [used] } = await db.query<{ total: number; recent: number }>(`
      select count(*)::int as total, count(*) filter
        (where actor_id=$2 and created_at>=now()-interval '1 minute')::int as recent
      from milk.api_events where integration_id=$1`, [id, scope.actorId]);
    if (used.total >= 5000 || used.recent >= 30) problem(429, "API_RATE_LIMIT");
    const { rows: [event] } = await db.query<{ id: string }>(`
      insert into milk.api_events(integration_id,app_id,actor_id) values ($1,$2,$3) returning id`,
    [id, scope.appId, scope.actorId]);
    return event.id;
  });
}

export async function apiCall(ctx: ServiceContext, scope: Scope, manifest: Manifest, call: ApiCall) {
  if (scope.guestSession) problem(403, "FORBIDDEN");
  if (!manifest.services?.api?.includes(call.name)) problem(403, "UNDECLARED_SERVICE");
  if (ctx.simulation || scope.environment === "preview") {
    const result = await fixture(ctx.pool, scope, "$api", call.name);
    if (result === undefined) problem(403, "PREVIEW_DENIED");
    return result;
  }
  const binding = await authorized(ctx.pool, scope, call.name);
  const { definition } = binding;
  const action = definition.actions.find(a => a.name === call.name);
  if (!action) problem(403, "API_NOT_CONNECTED");
  if (action.method === "SLACK") message(call.input);
  else if (action.method !== "MCP") validateInput(action, call.input);
  const target = await resolveTarget(ctx, binding.organization_id, definition);
  const key = await decrypt(ctx, binding, target.url);
  try { checkPayload(call.input, key); } catch { problem(400, "API_INPUT"); }
  const recheck = async () => {
    const current = await authorized(ctx.pool, scope, call.name);
    if (current.id !== binding.id || current.revision !== binding.revision ||
        current.owner_id !== binding.owner_id || current.ciphertext !== binding.ciphertext) {
      problem(409, "CONFIG_CHANGED");
    }
  };
  const id = await reserve(ctx, binding.id, scope);
  let success = false;
  try {
    await recheck();
    let response: unknown;
    if (action.method === "SLACK") {
      response = await notifySlack(ctx, key, action.channel, message(call.input));
    } else if (action.method === "MCP" && target.mcp) {
      response = await target.mcp.run({ alias: call.name, tool: action.tool, input: call.input }, key, recheck);
    } else if (definition.kind === "http" && action.method !== "MCP") {
      response = await ctx.externalApi(definition, action, key, call.input);
    } else problem(403, "API_NOT_CONNECTED");
    await recheck();
    try {
      const result = jsonValue.parse(response);
      checkPayload(result, key);
      if (hasArchiveCredential("response.json", JSON.stringify(result))) problem(502, "API_FORMAT");
      success = true;
      return result;
    } catch { problem(502, "API_FORMAT"); }
  } finally {
    // A provider may have committed a POST. Never turn its success into
    // an apparent failure because recording the usage counter went wrong.
    await ctx.pool.query("update milk.api_events set success=$2 where id=$1", [id, success]).catch(() => {});
  }
}
