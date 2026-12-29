import type { PoolClient } from "pg";
import { ApiKeySchema, IntegrationSchema, type Integration } from "../../../../packages/core/src/index.js";
import { hasArchiveCredential } from "../../../../packages/core/src/credential.js";
import { endpoint } from "../connections/network.js";
import { bearer } from "../connections/vault.js";
import { accepts, namedKey, type Location } from "../secrets/values.js";
import { problem, type ServiceContext } from "../services/common.js";

export type Binding = {
  id: string; organization_id: string; app_id: string | null; owner_id: string | null;
  secret_id: string | null; account_id: string | null;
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

export function destination(definition: Integration, url: string) {
  if (definition.kind === "slack") return "slack";
  return definition.kind === "http" ? "http:" + definition.auth + ":" + url
    : "mcp:" + definition.connector + ":" + url;
}
const secretLocation = (binding: Binding): Location =>
  ({ org: binding.organization_id, appId: binding.app_id, owner: binding.owner_id });

const purpose = "api:connection";
export async function encrypt(ctx: ServiceContext, binding: Omit<Binding, "ciphertext" | "revision" | "account_id">, key: string, db: PoolClient) {
  if (ctx.simulation) problem(403, "LOCAL_ONLY");
  const { definition, label, organization_id: org } = binding;
  const { url } = await resolveTarget(ctx, org, definition, db);
  if (definition.kind === "mcp" && !bearer.safeParse(key).success) problem(400, "API_KEY");
  accepts(destination(definition, url), key);
  const setup = JSON.stringify([label, definition, url]);
  if (hasArchiveCredential("config.json", setup) || setup.includes(JSON.stringify(key).slice(1, -1))) problem(400, "API_SENSITIVE_SETTING");
  const secret = binding.secret_id;
  return ctx.vault.seal(binding.id, secret ? "api:reference" : purpose, context(binding, url),
    secret ?? Buffer.from(key).toString("base64url"), org);
}

export async function decrypt(ctx: ServiceContext, binding: Binding, url: string, db?: PoolClient) {
  try {
    if (binding.secret_id) {
      const ref = await ctx.vault.open(binding.id, "api:reference", context(binding, url),
        binding.ciphertext, binding.organization_id);
      if (ref !== binding.secret_id) problem(503, "DISCONNECTED");
      return await namedKey(ctx, db ?? ctx.pool, secretLocation(binding), ref, destination(binding.definition, url));
    }
    const value = await ctx.vault.open(binding.id, purpose, context(binding, url), binding.ciphertext, binding.organization_id);
    return ApiKeySchema.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    problem(503, "DISCONNECTED");
  }
}
