import { z } from "zod";
import { ProjectSelection, SecretInfoSchema, SecretRefSchema, VariableNameSchema } from "./secrets.js";
import { isJson, jsonObject, portInput, record } from "./records.js";

// The server owns the origin and the authorization header. A flexible
// operation lets code select a relative path on that one origin.
export const sensitiveVariable = /(?:^|_)(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|AUTHORIZATION|COOKIE|PRIVATE_?KEY|DATABASE_URL|ACCESS_?KEY(?:_?ID)?)(?:_|$)/;
export const ApiNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/)
  .refine(name => !["constructor", "prototype", "then"].includes(name));
const validField = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/)
  .refine(name => !["constructor", "prototype"].includes(name));
const distinct = (names: string[]) => new Set(names).size === names.length;
export const ApiNamesSchema = z.array(ApiNameSchema).max(32).refine(distinct);
const method = z.enum(["GET", "POST", "MCP", "SLACK"]);
export const ApiCallSchema = z.strictObject({
  name: ApiNameSchema, method: method.optional(), input: portInput.refine(value => isJson(value, 32 * 1024)),
});
export type ApiCall = z.infer<typeof ApiCallSchema>;

const plain = z.string().trim().min(1).max(88).regex(/^[^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+$/);
const action = { name: ApiNameSchema, title: plain };
export const ApiPathSchema = z.string().max(512).regex(/^\/(?!\/)[a-zA-Z0-9._~+@:/-]*$/)
  .refine(path => !path.split("/").some(part => part === "." || part === ".."));
export const ApiQuerySchema = record(z.string().regex(/^[a-zA-Z0-9_$][a-zA-Z0-9_$.[\]-]{0,95}$/),
  z.union([z.number(), z.string().max(4096), z.boolean()]))
  .refine(query => Object.keys(query).length <= 64 && !["constructor", "prototype"].some(key => Object.hasOwn(query, key)));
const execution = z.enum(["scheduled", "both"]);
const tool = z.string().max(128).regex(/^[a-zA-Z0-9_.-]+$/);
export const mcpFields = ["jsonrpc", "id", "method", "params"] as const;
// This opt-in HTTP mode is scoped to one tool and one fixed endpoint.
// The transport owns the handshake, all headers and the session lifetime.
export const McpJobCallSchema = z.strictObject({
  jsonrpc: z.literal("2.0"), id: z.union([z.int(), z.string().max(256)]), method: z.literal("tools/call"),
  params: z.strictObject({ name: tool, arguments: jsonObject.optional() }),
});
const http = z.strictObject({
  ...action, method: z.enum(["GET", "POST"]), path: ApiPathSchema,
  fields: z.array(validField).max(24).refine(distinct),
  dynamic: z.literal(true).optional(), execution: execution.optional(), mcpTool: tool.optional(),
}).refine(a => !a.dynamic || (a.path === "/" && !a.fields.length));
const slack = z.strictObject({
  ...action, method: z.literal("SLACK"), channel: z.string().regex(/^[CG][A-Z0-9]{7,31}$/),
});
export const SlackMessageSchema = z.strictObject({
  text: z.string().trim().min(1).max(4000).regex(/^[^\0]+$/),
});
const mcp = z.strictObject({
  ...action, method: z.literal("MCP"), tool,
});
export const ApiAuthSchema = z.enum(["bearer", "x-api-key", "api-key", "apikey", "x-goog-api-key", "x-auth-token", "token", "authorization"]);
export const IntegrationSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("slack"), actions: z.array(slack).min(1).max(8) }),
  z.strictObject({
    kind: z.literal("http"),
    origin: z.url({ protocol: /^https$/ }).max(400).refine(value => {
      const url = URL.parse(value);
      return !!url && url.origin === value && !url.port;
    }),
    auth: ApiAuthSchema, accept: z.enum(["json-sse", "mcp"]).optional(), actions: z.array(http).max(8),
  }).refine(d => d.accept === "mcp"
    ? d.actions.length > 0 && d.actions.every(a => !!a.mcpTool && !a.dynamic && a.method === "POST" &&
        a.execution === "scheduled" && a.fields.length === mcpFields.length && mcpFields.every(name => a.fields.includes(name)))
    : d.actions.every(a => !a.mcpTool)),
  z.strictObject({
    kind: z.literal("mcp"), connector: z.string().max(128).regex(/^[a-z][a-z0-9_-]*@[1-9]\d*$/),
    actions: z.array(mcp).min(1).max(8),
  }),
]).refine(definition => distinct(definition.actions.map(a => a.name)));
export type Integration = z.infer<typeof IntegrationSchema>;
export type HttpIntegration = Extract<Integration, { kind: "http" }>;
export type ApiAuth = z.infer<typeof ApiAuthSchema>;

const rev = z.uuid();
const version = { revision: rev };
export const ApiKeySchema = z.string().regex(/^[!-~]{8,4096}$/);
const token = { key: ApiKeySchema.optional(), secret: SecretRefSchema.optional() };
const scope = { app: z.string().min(1).max(63).optional() };
export const NewIntegrationSchema = z.strictObject({
  ...scope, ...token, label: plain, definition: IntegrationSchema, projects: ProjectSelection.optional(),
}).refine(input => !!input.key !== !!input.secret)
  .refine(input => !input.projects || (!input.app && input.definition.actions.length > 0));
export const ChangeIntegrationSchema = z.strictObject({
  ...scope, ...version, ...token, confirmAccountChange: z.literal(true).optional(), definition: IntegrationSchema.optional(), enabled: z.boolean().optional(),
}).refine(value => !value.key || !value.secret)
  .refine(value => !!value.key || !!value.secret || !!value.definition || value.enabled !== undefined);
export const RemoveIntegrationSchema = z.strictObject({ ...scope, ...version });
export const GrantApiSchema = z.strictObject({ ...version, appId: z.string().min(1).max(128), allow: ApiNamesSchema,
  request: z.strictObject({ revisionId: z.string().min(1).max(128), name: ApiNameSchema }).optional(),
});
export const IntegrationInfoSchema = z.strictObject({
  id: rev, ...version, secretId: rev.optional(), label: plain, enabled: z.boolean(), updatedAt: z.iso.datetime(), definition: IntegrationSchema,
  grants: z.array(z.strictObject({ appId: z.string(), allow: ApiNamesSchema })),
  calls: z.int().nonnegative(), failures: z.int().nonnegative(), uncertain: z.int().nonnegative(),
});
export type IntegrationInfo = z.infer<typeof IntegrationInfoSchema>;
// A shared directory powers the organization and project pickers, the CLI
// and MCP discovery. Native services retain their own SDK and data policies.
export const providers = {
  stripe: { name: "Stripe", service: "api" },
  slack: { name: "Slack", service: "api" },
  resend: { name: "Resend", service: "email" },
  s3: { name: "S3", service: "storage" },
  http: { name: "API HTTPS", service: "api" },
  mcp: { name: "MCP", service: "api" },
} as const;
export type ProviderId = keyof typeof providers;
export const ProviderIdSchema = z.enum(Object.keys(providers) as ProviderId[]);
export const ProviderSummarySchema = z.strictObject({
  id: ProviderIdSchema, name: z.string(), service: z.enum(["api", "email", "storage"]),
  scopes: z.array(z.enum(["organization", "app"])), available: z.int().nonnegative(),
});
// The public SDK contract excludes the service host, channel and credential.
const parameter = z.enum(["string", "boolean", "number", "integer", "array", "object", "json"]);
export const ActionSignatureSchema = z.strictObject({
  name: ApiNameSchema, method, fields: z.array(z.string()),
  required: z.array(z.string()).optional(), types: z.record(z.string(), parameter).optional(),
  dynamic: z.literal(true).optional(), execution: execution.optional(), mcpTool: tool.optional(),
  additional: z.boolean().optional(), response: z.enum(["balance", "payouts", "receipt"]).optional(),
});
export type ActionSignature = z.infer<typeof ActionSignatureSchema>;
const descriptor = {
  ...ActionSignatureSchema.shape, provider: ProviderIdSchema, title: plain, label: plain, enabled: z.boolean(),
};
const target = z.strictObject({
  id: z.string(), slug: z.string(), name: z.string(), ownerName: z.string(), ownerId: z.string().optional(),
  audience: z.int().nonnegative(), organization: z.boolean(), requested: z.array(ApiNameSchema),
  requests: z.array(z.strictObject({ revisionId: z.string(), live: z.boolean(), names: ApiNamesSchema })),
});
export const ApiCatalogSchema = z.strictObject({
  providers: z.array(ProviderSummarySchema),
  projects: z.array(z.strictObject({ slug: z.string(), name: z.string() })).optional(),
  actions: z.array(z.strictObject(descriptor)),
  management: z.strictObject({ secrets: z.array(SecretInfoSchema), integrations: z.array(IntegrationInfoSchema), apps: z.array(target) }).optional(),
});
export type ApiCatalog = z.infer<typeof ApiCatalogSchema>;

const publicText = z.string().min(1).max(4096).regex(/^[^\0]+$/);
export const PublicVariableSchema = z.strictObject({
  value: publicText, previewValue: publicText.optional(), revision: rev.optional(),
});
export const AppConfigSchema = z.strictObject({
  variables: z.array(z.strictObject({
    name: VariableNameSchema, preview: z.boolean(), details: PublicVariableSchema.optional(),
    shared: z.literal(true).optional(), overrides: z.literal(true).optional(),
  })),
  actions: z.array(z.strictObject({
    ...descriptor, source: z.enum(["team", "app"]), authorized: z.boolean(),
  })),
  declared: ApiNamesSchema, requested: z.array(ApiNameSchema),
  integrations: z.array(IntegrationInfoSchema).optional(), secrets: z.array(SecretInfoSchema).optional(),
});
export type AppConfig = z.infer<typeof AppConfigSchema>;

export const stripePreset: HttpIntegration = {
  kind: "http", origin: "https://api.stripe.com", auth: "bearer",
  actions: [
    { name: "stripe_solde", title: "Consulter le solde", method: "GET", path: "/v1/balance", fields: [] },
    { name: "stripe_virements", title: "Lister les virements", method: "GET", path: "/v1/payouts", fields: ["limit"] },
  ],
};

export function isStripePreset(definition: Integration): boolean {
  return definition.kind === "http" && definition.origin === stripePreset.origin &&
    definition.auth === stripePreset.auth && definition.actions.length > 0 &&
    definition.actions.every(a => !a.dynamic && !a.execution && a.method === "GET" && stripePreset.actions.some(b => a.path === b.path &&
      a.fields.length === b.fields.length && a.fields.every(f => b.fields.includes(f))));
}

export function providerOf(definition: Integration) {
  return isStripePreset(definition) ? "stripe" as const : definition.kind;
}
