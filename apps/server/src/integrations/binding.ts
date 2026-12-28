import type { PoolClient } from "pg";
import { ApiKeySchema, IntegrationSchema, type Integration } from "../../../../packages/core/src/index.js";
import { hasArchiveCredential } from "../../../../packages/core/src/credential.js";
import { endpoint } from "../connections/network.js";
import { bearer } from "../connections/vault.js";
import { problem, type ServiceContext } from "../services/common.js";

export type Binding = {
  id: string; organization_id: string; app_id: string | null; owner_id: string | null;
  label: string; definition: Integration; ciphertext: string; enabled: boolean; revision: string;
};

// The endpoint of an MCP connector can move with the operator's settings.
// Bind to its actual destination too, and never resolve user accounts here.
export async function resolveTarget(ctx: ServiceContext, org: string, definition: Integration, db?: PoolClient) {
  if (definition.kind === "slack") return { url: "https://slack.com/api/chat.postMessage", mcp: undefined };
  if (definition.kind === "http") {
    const target = endpoint(definition.origin);
    return { url: target.origin, mcp: undefined };
  }
  if (!ctx.mcp) problem(403, "API_MCP_UNAVAILABLE");
  const mcp = await ctx.mcp(org, definition.connector, db);
  if (definition.actions.some(a => !mcp.tools.some(t => t.name === a.tool))) problem(400, "API_UNKNOWN_TOOL");
  return { url: mcp.url, mcp };
}

function context(binding: Pick<Binding, "app_id" | "owner_id" | "definition">, url: string) {
  // Restore a canonical property order after the jsonb round trip.
  return JSON.stringify([binding.app_id, binding.owner_id, url, IntegrationSchema.parse(binding.definition)]);
}

const purpose = "api:connection";
export async function encrypt(ctx: ServiceContext, binding: Omit<Binding, "ciphertext" | "revision">, key: string, db: PoolClient) {
  if (ctx.simulation) problem(403, "LOCAL_ONLY");
  const { definition, label, organization_id: org } = binding;
  const { url } = await resolveTarget(ctx, org, definition, db);
  if (definition.kind === "mcp" && !bearer.safeParse(key).success) problem(400, "API_KEY");
  if (/^[rs]k_(?:test|live)_/.test(key) && new URL(url).origin !== "https://api.stripe.com") problem(400, "API_WRONG_DESTINATION");
  if (key.startsWith("xoxb-") && definition.kind !== "slack") problem(400, "API_WRONG_DESTINATION");
  const setup = JSON.stringify([label, definition, url]);
  if (hasArchiveCredential("config.json", setup) || setup.includes(key)) problem(400, "API_SENSITIVE_SETTING");
  return ctx.vault.seal(binding.id, purpose, context(binding, url), Buffer.from(key).toString("base64url"), org);
}

export async function decrypt(ctx: ServiceContext, binding: Binding, url: string) {
  try {
    const value = await ctx.vault.open(binding.id, purpose, context(binding, url), binding.ciphertext, binding.organization_id);
    return ApiKeySchema.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    problem(503, "DISCONNECTED");
  }
}
