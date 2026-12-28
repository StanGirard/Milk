import { z } from "zod";
import { isStripePreset, SlackMessageSchema, stripePreset, type ActionSignature, type Integration } from "./integrations.js";

const property = z.object({ type: z.enum(["string", "boolean", "number", "integer", "array", "object"]) });
const object = z.object({
  properties: z.record(z.string(), z.unknown()).optional(), required: z.array(z.string()).optional(),
  additionalProperties: z.unknown().optional(),
});

export function signature(definition: Integration, action: Integration["actions"][number], inputSchema?: unknown): ActionSignature {
  const { name, method } = action;
  if (action.method === "SLACK") return {
    name, method, fields: ["text"], required: ["text"], types: { text: "string" }, response: "receipt",
  };
  if (action.method === "MCP") {
    const input = object.safeParse(inputSchema).data;
    const entries = Object.entries(input?.properties ?? {});
    const types = Object.fromEntries(entries.map(([name, value]) => [name, property.safeParse(value).data?.type ?? "json"] as const));
    return {
      name, method, fields: entries.map(([name]) => name), required: input?.required ?? [], types,
      additional: input?.additionalProperties !== false,
    };
  }
  if (isStripePreset(definition)) {
    if (action.path === "/v1/balance") return { name, method, fields: [], response: "balance" };
    return { name, method, fields: ["limit"], types: { limit: "integer" }, response: "payouts" };
  }
  return { name, method, fields: action.fields };
}

// Offline authoring knows the stock examples only. Configured schemas take
// precedence, including when a project assigns a different meaning to a name.
export function standardAction(name: string) {
  const action = stripePreset.actions.find(a => a.name === name);
  if (action) return signature(stripePreset, action);
  if (name === "slack_alerte") return {
    name, method: "SLACK", fields: ["text"], required: ["text"], types: { text: "string" }, response: "receipt",
  } satisfies ActionSignature;
}

// Static analysis can know a field exists without knowing the expression's
// value. At runtime every field is concrete and all required fields are checked.
export const dynamic = Symbol("expression");
export function inputIssue(action: ActionSignature, input: Record<string, unknown>, complete = true) {
  const expects = action.method === "SLACK" ? 'Use {text: "Message"} for Slack. The channel is fixed in Milk.'
    : action.fields.length ? "Allowed fields: " + action.fields.join(", ").slice(0, 250) + "." : "Call this action without parameters.";
  if (complete && action.required?.some(key => !Object.hasOwn(input, key))) {
    return action.name + " requires " + action.required.join(", ").slice(0, 200) + ". " + expects;
  }
  for (const [field, value] of Object.entries(input)) {
    if (!action.additional && !action.fields.includes(field)) return action.name + " received an unknown field. " + expects;
    if (value === dynamic) continue;
    if (action.method === "SLACK" && !SlackMessageSchema.safeParse({ text: value }).success) {
      return "Use 1 to 4,000 non-blank characters. " + expects;
    }
    if (action.response === "payouts" && (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 100)) {
      return "Use an integer limit between 1 and 100.";
    }
    if (action.method === "GET" && !["string", "number", "boolean"].includes(typeof value)) {
      return "GET parameters must be strings, numbers or booleans. " + expects;
    }
    const type = action.types && Object.hasOwn(action.types, field) ? action.types[field] : undefined;
    if (type && type !== "json" && (type === "integer" ? !Number.isInteger(value) : type === "array" ?
      !Array.isArray(value) : type === "object" ? !value || Array.isArray(value) || typeof value !== "object" : typeof value !== type)) {
      return action.name + " expects " + type + " for " + field.slice(0, 80) + ".";
    }
  }
}

const outputs = {
  receipt: z.object({ sent: z.literal(true), ts: z.string().optional() }),
  balance: z.object({ available: z.array(z.object({ amount: z.int(), currency: z.string().optional() })) }),
  payouts: z.object({ data: z.array(z.object({})) }),
};
export function validOutput(action: ActionSignature, value: unknown) {
  return !action.response || outputs[action.response].safeParse(value).success;
}
