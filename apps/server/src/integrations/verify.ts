import { z } from "zod";
import { isStripePreset, type Integration } from "../../../../packages/core/src/index.js";
import { problem, type ServiceContext } from "../services/common.js";
import { verifySlack } from "./slack.js";

// Only fixed, read-only provider probes. Never run a custom HTTP or MCP
// operation to "test" a credential during configuration.
export async function verifyProvider(ctx: ServiceContext, definition: Integration, key: string) {
  if (definition.kind === "slack") return "slack:" + await verifySlack(ctx, key);
  if (definition.kind !== "http" || !isStripePreset(definition)) return null;
  for (const action of definition.actions) {
    const balance = action.path === "/v1/balance";
    const response = await ctx.externalApi(definition, action, key, balance ? {} : { limit: 1 });
    const schema = balance ? z.object({ object: z.literal("balance"), available: z.array(z.unknown()) })
      : z.object({ object: z.literal("list"), data: z.array(z.unknown()) });
    if (!schema.safeParse(response).success) problem(502, "API_FORMAT");
  }
  // Stripe's restricted keys do not necessarily allow reading account
  // identity. We can distinguish the key mode, not the owning merchant.
  const mode = /^[rs]k_(test|live)_/.exec(key)?.[1];
  return mode ? "stripe:" + mode : null;
}

export function changedAccount(previous: string | null, next: string | null, confirmed?: boolean) {
  if (!previous || previous === next) return false;
  if (!confirmed) problem(409, "ACCOUNT_CHANGED");
  return true;
}
