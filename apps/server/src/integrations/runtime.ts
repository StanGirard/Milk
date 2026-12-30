import { inherited } from "./resources.js";
import type { Pool, PoolClient } from "pg";
import { IntegrationSchema, isStripePreset, type ApiCall, type Manifest } from "../../../../packages/core/src/index.js";
import { jsonObject, jsonValue } from "../../../../packages/core/src/records.js";
import { hasArchiveCredential } from "../../../../packages/core/src/credential.js";
import { inputIssue, signature, standardAction, validOutput } from "../../../../packages/core/src/actions.js";
import { MetadataStore } from "../base/index.js";
import { checkPayload, validator } from "../connections/contracts.js";
import type { Scope } from "../runtime/access.js";
import { problem, ServiceError, type ServiceContext } from "../services/common.js";
import { decrypt, resolveTarget, type Binding } from "./binding.js";
import { message, notifySlack } from "./slack.js";
import { contracts, fingerprint } from "./contracts.js";

// The local player calls a "production" revision in its own scratch database.
// This path deliberately has no dependency on an integration, grant or key.
async function fixture(pool: Pool, scope: Scope, group: "$env" | "$api", name: string) {
  const { rows: [row] } = await pool.query<{ fixture: string | null }>(`
    select r.source->>'milk/fixtures.json' as fixture from milk.apps a
    join milk.revisions r on r.app_id=a.id and r.id=$2
    where a.id=$1 and a.organization_id=$3 and
      (case when $4 then exists(select from milk.open_previews p where p.id=r.id)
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
    select case when $4 then case when v.name is null then t.preview_value else v.preview_value end
                else coalesce(v.value,t.value) end as value
    from milk.apps a
    left join milk.variables v on v.app_id=a.id and v.name=$2
    left join milk.team_variables t on t.organization_id=a.organization_id and t.name=$2 and ${inherited}
    where a.id=$1 and a.organization_id=$3 and ($4 or a.revision_id=$5)`,
  [scope.appId, name, scope.organizationId ?? "default", preview, scope.revisionId]);
  if (row?.value != null || !preview) return row?.value ?? null;
  const mock = await fixture(ctx.pool, scope, "$env", name);
  return typeof mock === "string" && mock.length <= 4096 ? mock : null;
}

// Re-evaluate the exact effective principal and the active revision at each
// external boundary, including after a long-running request or an MCP change.
export type TestLease = { token: string; version: number; name: string; api: string };
async function authorized(db: Pool | PoolClient, scope: Scope, name: string, lock = false, lease?: TestLease) {
  if (lease && lease.api !== name) problem(403, "JOB_ACCESS");
  // Only a test explicitly reserved by this owner may use a draft's contract.
  // Normal preview/app calls never receive a lease and still use fixtures.
  const revision = lease ? `a.version=$6 and a.owner_id=w.user_id
      and (a.revision_id=$2 or exists(select from milk.open_previews p where p.app_id=a.id and p.id=$2))
      and exists(select from milk.job_tests t where t.app_id=a.id and t.revision_id=$2
        and t.actor_id=w.user_id and t.name=$7 and t.token=$8 and t.result is null
        and t.started_at>clock_timestamp()-interval '60 seconds')` : "a.revision_id=$2";
  type Authorized = Binding & { grant: string; expected: string | null; key_version: string | null };
  const { rows: [row] } = await db.query<Authorized>(`
    select i.*, case when i.app_id is not null then a.owner_id end owner_id,
      g.revision as grant,k.fingerprint as expected,s.revision as key_version
    from milk.apps a join milk.api_grants g on g.organization_id=a.organization_id and g.app_id=a.id
    join milk.integrations i on g.integration_id=i.id and i.organization_id=a.organization_id
    left join milk.action_contracts k on k.app_id=a.id and k.revision_id=$2 and k.name=g.name
    left join milk.secrets s on s.id=i.secret_id
    join milk.workspace_members w on w.organization_id=a.organization_id and w.user_id=$3 and not w.disabled
    join milk.workspace_members o on o.organization_id=a.organization_id and o.user_id=a.owner_id and not o.disabled
    where a.id=$1 and ${revision} and a.organization_id=$4 and g.name=$5 and i.enabled
      and (i.app_id is null or i.app_id=a.id)
      and (a.owner_id=w.user_id or a.organization_access or
        exists (select from milk.app_members m where m.user_id=w.user_id and m.app_id=a.id))
    ${lock ? "for share of i,g,w,o" : ""}`,
  [scope.appId, scope.revisionId, scope.actorId, scope.organizationId ?? "default", name,
    ...(lease ? [lease.version, lease.name, lease.token] : [])]);
  if (!row) problem(403, "API_NOT_CONNECTED");
  // A nullable outer join cannot lock the named secret. Check its revision
  // under a separate shared lock until the scheduled snapshot commits.
  if (lock && row.secret_id) {
    const secret = await db.query("select from milk.secrets where id=$1 and revision=$2 for share",
      [row.secret_id, row.key_version]);
    if (secret.rowCount !== 1) problem(409, "CONFIG_CHANGED");
  }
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
    const known = ctx.simulation ? undefined : (await contracts(ctx, ctx.pool, scope.organizationId ?? "default",
      scope.appId, [call.name])).get(call.name);
    const contract = known?.signature ?? standardAction(call.name);
    if (contract?.execution === "scheduled") problem(403, "API_SCHEDULED_ONLY");
    if (contract && call.method && contract.method !== call.method) problem(409, "API_CONTRACT_CHANGED");
    if (contract && inputIssue(contract, call.input)) problem(400, "API_INPUT");
    if (contract?.method === "MCP") {
      if (!known?.tool) problem(403, "PREVIEW_DENIED");
      if (!validator(known.tool.inputSchema)(call.input)) problem(400, "API_INPUT");
    }
    const result = await fixture(ctx.pool, scope, "$api", call.name);
    if (result === undefined) problem(403, "PREVIEW_DENIED");
    if ((contract && !validOutput(contract, result)) ||
        (known?.tool?.outputSchema && !validator(known.tool.outputSchema)(result))) problem(400, "API_FIXTURE");
    return result;
  }
  return (await connected(ctx, scope, call, "interactive")).result;
}

// Scheduled calls have their own permission. A browser cannot ask for
// this execution mode, and an existing interactive grant never implies it.
export async function scheduledApi(ctx: ServiceContext, scope: Scope, manifest: Manifest, call: ApiCall, beforeSend: () => Promise<void>, lease?: TestLease) {
  if (ctx.simulation || scope.guestSession || (scope.environment !== "production" && !lease) ||
      !manifest.services?.api?.includes(call.name)) problem(403, "UNDECLARED_SERVICE");
  return connected(ctx, scope, call, "scheduled", beforeSend, lease);
}

export async function readBalance(ctx: ServiceContext, scope: Scope, manifest: Manifest, name: string, currency: string, beforeSend?: () => Promise<void>, lease?: TestLease) {
  if (ctx.simulation || scope.guestSession || (scope.environment !== "production" && !lease) ||
      !manifest.services?.api?.includes(name)) problem(403, "UNDECLARED_SERVICE");
  const { result, recheck } = await connected(ctx, scope, { name, input: {} }, "balance", beforeSend, lease);
  if (!result || typeof result !== "object" || Array.isArray(result) || !Array.isArray(result.available)) {
    problem(502, "API_FORMAT");
  }
  let amount: number | undefined;
  for (const item of result.available) {
    if (!item || typeof item !== "object" || Array.isArray(item) || item.currency !== currency) continue;
    if (amount !== undefined || typeof item.amount !== "number" || !Number.isSafeInteger(item.amount)) {
      problem(502, "JOB_CURRENCY");
    }
    amount = item.amount;
  }
  if (amount === undefined) problem(502, "JOB_CURRENCY");
  return { amount, recheck };
}

async function connected(ctx: ServiceContext, scope: Scope, call: ApiCall, mode: "balance" | "interactive" | "scheduled",
  beforeSend?: () => Promise<void>, lease?: TestLease) {
  const binding = await authorized(ctx.pool, scope, call.name, false, lease);
  const { definition } = binding;
  const action = definition.actions.find(a => a.name === call.name);
  if (!action || (mode === "balance" && (
    !isStripePreset(definition) || action.method !== "GET" || action.path !== "/v1/balance"
  ))) problem(403, "API_NOT_CONNECTED");
  if (mode === "scheduled" && (!("execution" in action) || !action.execution ||
      (action.method !== "GET" && action.method !== "POST"))) problem(403, "JOB_ACCESS");
  if (mode === "interactive" && "execution" in action && action.execution === "scheduled") {
    problem(403, "API_SCHEDULED_ONLY");
  }
  if (call.method && action.method !== call.method) problem(409, "API_CONTRACT_CHANGED");
  const target = await resolveTarget(ctx, binding.organization_id, definition);
  const tool = action.method === "MCP" ? target.mcp?.tools.find(t => t.name === action.tool) : undefined;
  const contract = signature(definition, action, tool?.inputSchema);
  if (inputIssue(contract, call.input) || (tool && !validator(tool.inputSchema)(call.input))) problem(400, "API_INPUT");
  const key = await decrypt(ctx, binding, target.url);
  if (binding.expected && binding.expected !== fingerprint(definition, call.name)) problem(409, "API_CONTRACT_CHANGED");
  try { checkPayload(call.input, key); } catch { problem(400, "API_INPUT"); }
  const recheck = async (client?: PoolClient) => {
    const current = await authorized(client ?? ctx.pool, scope, call.name, !!client, lease);
    // Editing another project's access bumps the shared form revision.
    // The operation depends on the selected grant and credential only.
    if (current.id !== binding.id || current.grant !== binding.grant || current.key_version !== binding.key_version ||
        current.owner_id !== binding.owner_id || current.ciphertext !== binding.ciphertext) {
      problem(409, "CONFIG_CHANGED");
    }
  };
  const id = await reserve(ctx, binding.id, scope);
  let outcome: "refused" | "confirmed" | "unknown" = "refused";
  const send = action.method === "SLACK" || action.method === "POST";
  try {
    await recheck();
    await beforeSend?.();
    let response: unknown;
    const session = definition.kind === "http" && definition.accept === "mcp";
    if (send && !session) outcome = "unknown";
    if (action.method === "SLACK") {
      response = await notifySlack(ctx, key, action.channel, message(call.input));
    } else if (action.method === "MCP" && target.mcp) {
      response = await target.mcp.run({ alias: call.name, tool: action.tool, input: call.input }, key, recheck);
    } else if (definition.kind === "http" && action.method !== "MCP") {
      response = await ctx.externalApi(definition, action, key, call.input, session ? async () => {
        // Initialization can outlive a permission, release or job lease.
        // Only a dispatched tools/call can leave its result uncertain.
        await recheck();
        await beforeSend?.();
        outcome = "unknown";
      } : undefined, mode === "interactive" ? "interactive" : "scheduled");
    } else problem(403, "API_NOT_CONNECTED");
    // A Slack response has already been reduced to a receipt. A change to
    // access while sending cannot undo it. Never encourage a duplicate send.
    if (send) outcome = "confirmed";
    if (action.method !== "SLACK") await recheck();
    try {
      const result = jsonValue.parse(response);
      if (!validOutput(contract, result)) problem(502, "API_FORMAT");
      checkPayload(result, key);
      if (hasArchiveCredential("response.json", JSON.stringify(result))) problem(502, "API_FORMAT");
      outcome = "confirmed";
      return { result, recheck };
    } catch { problem(502, "API_FORMAT"); }
  } catch (error) {
    if (send && outcome === "confirmed") problem(409, "API_SENT");
    if (outcome === "unknown") {
      if (error instanceof ServiceError && ["API_FORMAT", "API_TOO_LARGE"].includes(error.code)) {
        outcome = "confirmed";
        problem(409, "API_SENT");
      }
      if (error instanceof ServiceError && [400, 403, 429].includes(error.status)) outcome = "refused";
      else problem(502, "API_OUTCOME_UNKNOWN");
    }
    throw error;
  } finally {
    // A provider may have committed a POST. Never turn its success into
    // an apparent failure because recording the usage counter went wrong.
    await ctx.pool.query("update milk.api_events set success=$2,outcome=$3 where id=$1",
      [id, outcome === "unknown" ? null : outcome === "confirmed", outcome]).catch(() => {});
  }
}
