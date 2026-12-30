import { z } from "zod";
import { JobDiagnosticSchema, JobProblemSchema, JobTestsSchema, ScriptExampleOutput, ScriptExampleSchema, TestedJobSchema, TestJobInput } from "./job-tests.js";
import { metricFormats } from "./trends.js";
import { SchemaChangeSchema } from "./schema-change.js";
import {
  AppAliasSchema, AppExchangeCatalogSchema, AppExchangeReviewSchema, AppExportsSchema, AppExportSchema, AppImportSchema, GrantExchangeSchema,
} from "./exchanges.js";
import { jsonObject, record } from "./records.js";
import { connectionAlias, connectorId, DatabaseSchemaSchema, JobSchema, FilesSchema, identifier, ManifestSchema, SlugSchema, validateFiles, toolName } from "./project.js";
import {
  ConfigureEmailSchema, ConfigureStorageSchema, MailDomainsSchema, ReceiptSchema, MailKeyInput, SenderKeyInput,
  ResourceQuery, ResourceProjects, ResourceSelection, GrantResourceSchema,
  AddBucketSchema, ProvisionBucketSchema, BucketKeyInput, TeamBucketSchema, AddSenderSchema, ServiceOverviewSchema, TeamSenderSchema, serviceSwitch,
} from "./services.js";
import {
  ActionSignatureSchema, ApiCatalogSchema, ApiNameSchema, AppConfigSchema, ChangeIntegrationSchema, GrantApiSchema,
  NewIntegrationSchema, PublicVariableSchema, RemoveIntegrationSchema,
} from "./integrations.js";
import { CreateSecretSchema, ProjectTarget, RotateSecretSchema, RemoveSecretSchema, SecretInfoSchema, SecretRefSchema, VariableNameSchema } from "./secrets.js";
import { PortRequestSchema, PortResponseSchema } from "./port.js";
import {
  AudienceSchema, MembershipsSchema, OrganizationNameSchema, OrganizationSchema, PortalOptionsSchema,
} from "./organizations.js";

const id = z.string().min(1);
const name = z.string().min(1);
const email = z.email();
const time = z.iso.datetime();
// Zero is a reserved address with isolated drafts and no production revision.
const version = z.int().nonnegative();
const changes = z.array(z.string());
const empty = z.strictObject({});
export const OkSchema = z.strictObject({ ok: z.literal(true) });
export type Ok = z.infer<typeof OkSchema>;
// Public access is distinct from workspace, viewer and invited guest permissions.
// Only the owner's exact selection is shared, never a wildcard.
export const PublicFieldsSchema = record(identifier, z.array(identifier).min(1)
  .refine(fields => new Set(fields).size === fields.length));
const sitePassword = z.string().min(8).max(128).refine(value => !!value.trim() && !value.includes("\0"));
const audienceStatus = AudienceSchema.extend({ public: z.boolean().optional(), passwordProtected: z.boolean().optional() });
const publicSettings = z.strictObject({
  version: z.int().nonnegative(), revisionId: id, shareId: z.uuid().nullable(),
  fields: PublicFieldsSchema, available: PublicFieldsSchema, passwordProtected: z.boolean().optional(),
});
export const ActorSchema = z.strictObject({ id, name, email });
const guestEmail = z.email().max(254).toLowerCase();
const GuestSessionSchema = z.strictObject({
  user: ActorSchema, name, version: z.int().positive(), revisionId: id,
});
export type GuestSession = z.infer<typeof GuestSessionSchema>;
export type Actor = z.infer<typeof ActorSchema>;
export const MeSchema = z.strictObject({ user: ActorSchema.nullable(), isAdmin: z.boolean() });
export type Me = z.infer<typeof MeSchema>;
export const WorkspaceMemberSchema = ActorSchema.extend({ isAdmin: z.boolean(), disabled: z.boolean() });
export type WorkspaceMember = z.infer<typeof WorkspaceMemberSchema>;
export const CliTokenSchema = z.strictObject({ id, name, createdAt: time, expiresAt: time });
export type CliToken = z.infer<typeof CliTokenSchema>;

export const ServiceStatusSchema = z.enum(["ready", "disabled", "disconnected", "error"]);
export type ServiceStatus = z.infer<typeof ServiceStatusSchema>;
export const ConnectionStatusSchema = z.strictObject({
  alias: connectionAlias, connector: connectorId, allow: z.array(toolName), status: ServiceStatusSchema,
});
export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>;
export const ConnectorSchema = z.strictObject({
  id: connectorId, name, tools: z.array(toolName), available: z.boolean().optional(),
});
export type Connector = z.infer<typeof ConnectorSchema>;
export const UserConnectionSchema = z.strictObject({ connector: connectorId, updatedAt: time });
export type UserConnection = z.infer<typeof UserConnectionSchema>;

export const ToolSchema = z.strictObject({
  name: toolName, description: z.string().optional(), inputSchema: jsonObject,
});
export type Tool = z.infer<typeof ToolSchema>;
export const AuditEventSchema = z.strictObject({
  id, actorId: id.nullable(), action: name, details: jsonObject, createdAt: time,
});
export type AuditEvent = z.infer<typeof AuditEventSchema>;

export const RoleSchema = z.enum(["owner", "editor", "viewer"]);
export type Role = z.infer<typeof RoleSchema>;
export const AppMemberSchema = ActorSchema.extend({ role: RoleSchema });
export type AppMember = z.infer<typeof AppMemberSchema>;
export const RevisionSummarySchema = z.strictObject({
  id, createdAt: time, authorName: name, baseVersion: z.int().nonnegative(),
  preview: z.boolean(), changes,
});
export type RevisionSummary = z.infer<typeof RevisionSummarySchema>;
export const InventoryItemSchema = z.strictObject({
  slug: SlugSchema, name, description: z.string(), revisionId: id,
  version, updatedAt: time, ownerName: name, ownerDisabled: z.literal(true).optional(),
});
export type InventoryItem = z.infer<typeof InventoryItemSchema>;
// Released CLIs reject unknown summary keys. Only administrators get ownerDisabled.
export const AppSummarySchema = InventoryItemSchema.omit({ ownerDisabled: true }).extend({
  ownRelease: z.boolean().optional(),
  latestDraft: z.strictObject({ revisionId: id, createdAt: time, own: z.boolean() }).optional(),
  public: z.boolean().optional(), passwordProtected: z.boolean().optional(), role: RoleSchema, favorite: z.boolean(), hasCover: z.literal(true).optional(), draftCount: z.int().positive().optional(),
});
export type AppSummary = z.infer<typeof AppSummarySchema>;
export const AppDetailSchema = AppSummarySchema.extend({
  members: z.array(AppMemberSchema),
  revisions: z.array(RevisionSummarySchema),
  connections: z.array(ConnectionStatusSchema),
  database: ServiceStatusSchema,
  tables: z.array(identifier),
  ownerDisabled: z.literal(true).optional(),
});
export type AppDetail = z.infer<typeof AppDetailSchema>;

export const ProblemSchema = z.strictObject({
  revisionId: id, message: z.string(), file: z.string().optional(), line: z.int().positive().optional(),
  count: z.int().positive(), lastSeenAt: time,
});
export type Problem = z.infer<typeof ProblemSchema>;

export const CheckoutSchema = z.strictObject({
  manifest: ManifestSchema, source: FilesSchema, revisionId: id, version,
});
export type Checkout = z.infer<typeof CheckoutSchema>;
export const DiagnosticSchema = z.strictObject({
  code: z.string().regex(/^[A-Z_]+$/), severity: z.enum(["error", "warning"]),
  file: name, line: z.int().positive(), message: name,
});
export type Diagnostic = z.infer<typeof DiagnosticSchema>;
const diagnostics = z.array(DiagnosticSchema).max(32);
export const RevisionReviewSchema = z.strictObject({
  revisionId: id, version, baseVersion: version, state: z.enum(["live", "draft", "outdated", "history"]),
  diagnostics, codeValid: z.boolean(), canPublish: z.boolean(), canApprove: z.boolean(),
  schema: DatabaseSchemaSchema.nullable(), changes,
  preview: z.strictObject({ openedAt: time.nullable(), readyAt: time.nullable(), usedAt: time.nullable() }),
  otherDrafts: version, organization: z.boolean(), audience: version,
  email: z.enum(["off", "ready", "disabled"]), storage: z.enum(["off", "ready", "disabled"]),
  exchanges: z.array(AppExchangeReviewSchema).optional(),
  exports: AppExportsSchema.optional(),
  actions: z.array(z.strictObject({
    name: ApiNameSchema, label: z.string().optional(), contract: ActionSignatureSchema.optional(),
    status: z.enum(["missing", "denied", "paused", "changed", "ready", "simulated"]),
    fixture: z.enum(["missing", "invalid", "ready"]), approvalUrl: z.url({ protocol: /^https?$/ }).optional(),
  })),
  jobs: z.array(z.strictObject({
    name: identifier, status: z.enum(["start", "restart", "remove", "active", "paused"]),
    before: JobSchema.optional(), after: JobSchema.optional(),
  })),
  studioUrl: z.url({ protocol: /^https?$/ }),
});
export type RevisionReview = z.infer<typeof RevisionReviewSchema>;
const mode = z.enum(["draft", "publish"]);
export const DeployInputSchema = z.strictObject({
  manifest: ManifestSchema, source: FilesSchema, assets: FilesSchema,
  preview: z.boolean().optional(), version: version.optional(), mode: mode.optional(),
  expectedRevisionId: id.max(128).optional(),
}).refine((d) => d.mode ? d.preview === undefined
    : !!d.preview === (d.version !== undefined) && d.version !== 0,
    "Use mode or the legacy preview flag with a positive base version")
  .refine(d => d.expectedRevisionId === undefined || d.version !== undefined, "A revision requires a base version")
  .refine((d) => Object.hasOwn(d.source, "milk.yaml") && Object.hasOwn(d.assets, "index.html"),
    "Missing milk.yaml or index.html")
  .refine((d) => validateFiles(d.source, "source") && validateFiles(d.assets, "assets"),
    "File count or byte limit exceeded");
export type DeployInput = z.infer<typeof DeployInputSchema>;
export const SchedulePolicySchema = z.enum(["auto", "paused", "confirm-post"]);
export type SchedulePolicy = z.infer<typeof SchedulePolicySchema>;
export const ReleaseScheduleSchema = z.strictObject({
  name: identifier, enabled: z.boolean(), nextRun: time.nullable(),
  reason: z.enum(["started", "restarted", "unchanged", "paused", "requested_pause", "confirm_post", "manual_update",
    "unavailable", "unscheduled", "removed", "already_published"]),
});
export type ReleaseSchedule = z.infer<typeof ReleaseScheduleSchema>;
export const DeployResultSchema = z.strictObject({
  schedules: z.array(ReleaseScheduleSchema).optional(),
  slug: SlugSchema, revisionId: id, version, url: z.httpUrl(), preview: z.boolean(), changes, diagnostics: diagnostics.optional(),
});
export type DeployResult = z.infer<typeof DeployResultSchema>;

function route<
  const M extends "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  const P extends `/api/${string}`,
  I extends z.ZodType, O extends z.ZodType,
>(method: M, path: P, input: I, output: O) {
  return { method, path, input, output } as const;
}

const login = z.strictObject({ email, password: z.string().min(1) });
const organization = z.strictObject({ name: OrganizationNameSchema });
const host = z.strictObject({ host: z.string().min(1).max(247) });
const domain = host.extend({ verified: z.boolean(), target: name, challenge: name, zone: name.optional() });
const zone = host.extend({
  verified: z.boolean(), target: name, challenge: name.optional(), assigned: z.int().nonnegative(),
});
const zoneProof = z.strictObject({ txt: z.boolean(), wildcard: z.boolean(), verified: z.boolean() });
const singleUseToken = z.string().regex(/^[\w-]{43}$/);
export const GoogleReturnSchema = z.string().refine(path => path === "/" || path === "/join" ||
  (path.startsWith("/apps/") && SlugSchema.safeParse(path.slice(6).replace(/\/$/, "")).success));
const issued = z.strictObject({ token: id, expiresAt: time });
const change = z.strictObject({ version });
const activation = change.extend({ expectedShareId: z.uuid().nullable().optional() });
export const JobRunSchema = JobDiagnosticSchema.extend({
  running: z.literal(true).optional(),
  id, name: identifier, version, trigger: z.enum(["manual", "schedule"]), scheduledAt: time,
  startedAt: time, durationMs: z.int().nonnegative(), rows: z.int().nonnegative(), error: z.string().nullable(),
});
export type JobRun = z.infer<typeof JobRunSchema>;
export const JobStatusSchema = z.strictObject({ name: identifier, definition: JobSchema,
  enabled: z.boolean(), nextRun: time.nullable() });
export type JobStatus = z.infer<typeof JobStatusSchema>;
export const ScheduledReceiptSchema = z.strictObject({
  scheduledAt: time, startedAt: time, rows: z.int().nonnegative(), running: z.literal(true).optional(),
  durationMs: z.int().nonnegative().optional(),
  error: z.union([JobProblemSchema, z.literal("UNKNOWN_ERROR")]).nullable(),
});
export type ScheduledReceipt = z.infer<typeof ScheduledReceiptSchema>;
export const SourceHealthSchema = z.strictObject({
  name: identifier, expected: z.boolean(),
  status: z.enum(["paused", "unscheduled", "pending", "passed", "stale", "failed", "denied", "unknown", "empty"]),
  lastScheduled: ScheduledReceiptSchema.nullable(), lastSuccessAt: time.nullable(),
});
export type SourceHealth = z.infer<typeof SourceHealthSchema>;
export const JobHealthSchema = z.strictObject({
  version: z.int().positive(), revisionId: id, checkedAt: time, sources: z.array(SourceHealthSchema).max(12),
});
export type JobHealth = z.infer<typeof JobHealthSchema>;
const discovery = z.strictObject({
  url: z.url({ protocol: /^https$/ }).refine((url) => {
    const parsed = URL.parse(url);
    return parsed && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
  }),
  token: id.optional(),
});
export const routes = {
  me: route("GET", "/api/me", empty, MeSchema),
  context: route("GET", "/api/context", empty, z.strictObject({ user: ActorSchema, organization: OrganizationSchema })),
  options: route("GET", "/api/options", empty, PortalOptionsSchema),
  register: route("POST", "/api/register", login.extend({
    name: OrganizationNameSchema.regex(/[\p{L}\p{N}]/u).regex(/^[\p{L}\p{M}\p{N}\p{Zs}_.'’·\p{Pd}]+$/u),
    email: email.max(254),
    password: z.string().min(8).max(128),
    organization: OrganizationNameSchema,
  }), MeSchema),
  google: route("POST", "/api/auth/google", z.strictObject({
    returnTo: GoogleReturnSchema.optional(), invitation: singleUseToken.optional(),
  }).refine(value => !value.invitation || value.returnTo === "/join"),
    z.strictObject({ url: z.url({ protocol: /^https$/ }) })),
  organizations: route("GET", "/api/organizations", empty, MembershipsSchema),
  createOrganization: route("POST", "/api/organizations", organization, MembershipsSchema),
  renameOrganization: route("PATCH", "/api/organizations/:id", organization, MembershipsSchema),
  switchOrganization: route("POST", "/api/organizations/:id/switch", empty, MembershipsSchema),
  login: route("POST", "/api/login", login, MeSchema),
  join: route("POST", "/api/join", login.extend({ token: id, name }), MeSchema),
  changePassword: route("POST", "/api/password", z.strictObject({
    currentPassword: z.string().min(1).max(128),
    newPassword: z.string().min(8).max(128),
  }).refine(({ currentPassword, newPassword }) =>
    currentPassword.normalize("NFKC") !== newPassword.normalize("NFKC")), OkSchema),
  requestReset: route("POST", "/api/password/request", z.strictObject({
    email: email.max(254).toLowerCase(),
  }), OkSchema),
  resetPassword: route("POST", "/api/password/reset", z.strictObject({
    token: singleUseToken, newPassword: z.string().min(8).max(128),
  }), OkSchema),
  logout: route("POST", "/api/logout", empty, OkSchema),
  invite: route("POST", "/api/invites", z.strictObject({ email: email.optional() }), issued),
  pendingInvites: route("GET", "/api/invites", empty, z.strictObject({
    invites: z.array(z.strictObject({ id, email: email.nullable(), createdAt: time, expiresAt: time, sent: z.boolean() })),
  })),
  revokeInvite: route("DELETE", "/api/invites/:id", empty, OkSchema),
  acceptInvite: route("POST", "/api/invites/accept", z.strictObject({ token: id.max(256) }), MembershipsSchema),
  emailInvite: route("POST", "/api/invites/email",
    z.strictObject({ email: email.max(254).toLowerCase(), token: singleUseToken }), OkSchema),
  members: route("GET", "/api/members", empty, z.strictObject({ members: z.array(WorkspaceMemberSchema) })),
  setMember: route("PATCH", "/api/members/:userId", z.strictObject({
    isAdmin: z.boolean().optional(), disabled: z.boolean().optional(),
  }).refine((m) => m.isAdmin !== undefined || m.disabled !== undefined), OkSchema),
  tokens: route("GET", "/api/tokens", empty, z.strictObject({ tokens: z.array(CliTokenSchema) })),
  mintToken: route("POST", "/api/tokens", z.strictObject({ name }), issued.extend({ id })),
  revokeToken: route("DELETE", "/api/tokens/:tokenId", empty, OkSchema),
  apps: route("GET", "/api/apps", empty, z.strictObject({ apps: z.array(AppSummarySchema) })),
  publicAccess: route("GET", "/api/apps/:slug/public-access", empty, publicSettings),
  setPublicAccess: route("PUT", "/api/apps/:slug/public-access", z.strictObject({
    version: z.int().positive(), revisionId: id, shareId: z.uuid().nullable(),
    fields: PublicFieldsSchema.nullable(),
    // An omitted password keeps the existing protection. Only an explicit null removes it.
    password: sitePassword.nullable().optional(),
  }).refine(input => input.fields !== null || input.password === undefined), publicSettings),
  unlockPublic: route("POST", "/api/public/:slug/unlock", z.strictObject({
    password: z.string().min(1).max(128),
  }), OkSchema),
  lockPublic: route("POST", "/api/public/:slug/lock", empty, OkSchema),
  publicApp: route("GET", "/api/public/:slug", empty, z.strictObject({
    slug: SlugSchema, name, revisionId: id, version: z.int().positive(), shareId: z.uuid(), url: z.httpUrl(),
    passwordProtected: z.literal(true).optional(),
  })),
  publicCard: route("GET", "/api/public/:slug/card", empty, z.strictObject({
    slug: SlugSchema, version: z.int().positive(), title: z.string().min(1).max(220),
    description: z.string().max(512), file: z.string().regex(/^[a-f0-9]{32}\.(?:png|webp)$/),
    artwork: z.enum(["generated", "cover", "custom"]),
  })),
  publicRuntime: route("POST", "/api/public/:slug/runtime", z.strictObject({
    revisionId: id, shareId: z.uuid(), version: z.int().positive(), request: PortRequestSchema,
  }), PortResponseSchema),
  audience: route("GET", "/api/apps/:slug/audience", empty, audienceStatus),
  setAudience: route("PUT", "/api/apps/:slug/audience", AudienceSchema, audienceStatus),
  resolveAppLink: route("POST", "/api/links/resolve", host, z.strictObject({ slug: SlugSchema })),
  domains: route("GET", "/api/apps/:slug/domains", empty, z.strictObject({
    domains: z.array(domain), managed: name.optional(), allowCustom: z.literal(false).optional(),
    inactive: z.array(name).optional(),
  })),
  zones: route("GET", "/api/domain-zones", empty, z.strictObject({ zones: z.array(zone), admin: z.boolean() })),
  addZone: route("POST", "/api/domain-zones", host, zone),
  verifyZone: route("POST", "/api/domain-zones/verify", host, zoneProof),
  removeZone: route("DELETE", "/api/domain-zones", host, OkSchema),
  subdomain: route("POST", "/api/apps/:slug/subdomains", z.strictObject({ zone: name.max(189), label: SlugSchema }), domain),
  addDomain: route("POST", "/api/apps/:slug/domains", host, domain),
  verifyDomain: route("POST", "/api/apps/:slug/domains/verify", host, domain),
  removeDomain: route("DELETE", "/api/apps/:slug/domains", host, OkSchema),
  inventory: route("GET", "/api/admin/apps", empty, z.strictObject({ apps: z.array(InventoryItemSchema) })),
  detail: route("GET", "/api/apps/:slug", empty, AppDetailSchema),
  cover: route("GET", "/api/apps/:slug/cover/:revisionId", empty, z.instanceof(Uint8Array)),
  favorite: route("PUT", "/api/apps/:slug/favorite", z.strictObject({ favorite: z.boolean() }), OkSchema),
  grant: route("PUT", "/api/apps/:slug/members/:userId", z.strictObject({
    role: RoleSchema.exclude(["owner"]),
  }), OkSchema),
  remove: route("DELETE", "/api/apps/:slug/members/:userId", empty, OkSchema),
  deleteApp: route("DELETE", "/api/apps/:slug", z.strictObject({ confirm: SlugSchema }), OkSchema),
  transfer: route("POST", "/api/apps/:slug/transfer", z.strictObject({ userId: id.regex(/^[^\0]+$/) }), OkSchema),
  deploy: route("POST", "/api/deploy", DeployInputSchema, DeployResultSchema),
  starter: route("POST", "/api/starters", z.strictObject({
    template: z.enum(["conges", "dejeuner", "stock", "pistes", "signal", "point-du-matin", "comptoir", "tresorerie", "dossiers", "vierge"]),
    title: z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/).optional(),
    slug: SlugSchema, mode: mode.optional(), balanceAction: ApiNameSchema.optional(), slackAction: ApiNameSchema.optional(),
  }), DeployResultSchema),
  schema: route("GET", "/api/apps/:slug/schema", empty, z.strictObject({
    revisionId: id, version, schema: DatabaseSchemaSchema.nullable(),
  })),
  schemaPlan: route("POST", "/api/apps/:slug/schema/plan", z.strictObject({
    schema: DatabaseSchemaSchema.nullable(),
  }), z.strictObject({
    version, status: z.enum(["unchanged", "additive", "disable", "incompatible"]),
    create: z.array(name), add: z.array(name), restore: z.array(name).optional(), conflicts: z.array(name),
  })),
  editor: route("GET", "/api/apps/:slug/editor/:revisionId", empty, CheckoutSchema.extend({
    editable: z.array(z.string()), direct: z.boolean(),
  })),
  exchanges: route("GET", "/api/apps/:slug/exchanges", empty, AppExchangeCatalogSchema),
  exchangeLayout: route("GET", "/api/apps/:slug/exchange-layout/:revisionId", empty, z.strictObject({
    direct: z.boolean(), cards: z.array(z.strictObject({
      name: AppAliasSchema, label: z.string().max(80), format: z.enum(metricFormats).optional(),
    })),
  })),
  grantExchange: route("PUT", "/api/apps/:slug/exchanges", GrantExchangeSchema, OkSchema),
  editDraft: route("POST", "/api/apps/:slug/edits", z.strictObject({
    revisionId: id.max(128), version, files: FilesSchema.refine(files =>
      Object.keys(files).length > 0 && validateFiles(files, "source")),
  }), DeployResultSchema),
  createDraft: route("POST", "/api/apps/:slug/drafts", z.strictObject({
    revisionId: id.max(128), version, email: z.literal(true).optional(),
    schemaChange: SchemaChangeSchema.optional(),
    exportAction: z.strictObject({ name: AppAliasSchema, definition: AppExportSchema.nullable() }).optional(),
    importAction: z.strictObject({
      name: AppAliasSchema, definition: AppImportSchema.nullable(),
      card: z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/).nullable().optional(),
      format: z.enum(metricFormats).optional(),
      sample: z.union([z.strictObject({ value: z.number() }), z.strictObject({ id: id.max(128) })]).optional(),
    }).refine(op => !op.format || (typeof op.card === "string" && op.definition?.type === "metric")).optional(),
    storage: z.strictObject({ visibility: z.enum(["personal", "team"]), provision: z.literal(true).optional() }).optional(),
    api: ApiNameSchema.optional(), job: z.strictObject({ name: identifier, definition: JobSchema.nullable() }).optional(),
  }), DeployResultSchema),
  guests: route("GET", "/api/apps/:slug/guests", empty, z.strictObject({
    ready: z.boolean(), guests: z.array(ActorSchema.extend({ lastLogin: time.nullable() })),
  })),
  addGuest: route("POST", "/api/apps/:slug/guests", z.strictObject({
    name: z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/), email: guestEmail,
  }), OkSchema),
  revokeGuest: route("DELETE", "/api/apps/:slug/guests/:guest", empty, OkSchema),
  guestSession: route("GET", "/api/apps/:slug/guest", empty, z.strictObject({ session: GuestSessionSchema.nullable() })),
  guestRequest: route("POST", "/api/apps/:slug/guest/request", z.strictObject({ email: guestEmail }), OkSchema),
  guestEnter: route("POST", "/api/apps/:slug/guest/enter", z.strictObject({
    ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }), OkSchema),
  guestLeave: route("POST", "/api/apps/:slug/guest/leave", empty, OkSchema),
  resources: route("GET", "/api/resources", empty, z.strictObject({
    admin: z.boolean(), projects: ResourceProjects, owned: z.array(SlugSchema),
    secrets: z.array(SecretInfoSchema.extend({ app: SlugSchema.optional() })),
    variables: z.array(PublicVariableSchema.extend({
      name: VariableNameSchema, revision: z.uuid(), app: SlugSchema.optional(),
      allowed: z.array(id).nullable().optional(),
    })),
    serviceKeys: z.array(z.strictObject({
      label: z.string(), app: SlugSchema.optional(), service: z.enum(["email", "storage", "api"]),
    })),
  })),
  setTeamVariable: route("PUT", "/api/variables/:name", PublicVariableSchema.extend({ allowed: ResourceSelection }), OkSchema),
  removeTeamVariable: route("DELETE", "/api/variables/:name", z.strictObject({ revision: z.uuid() }), OkSchema),
  integrations: route("GET", "/api/integrations", empty, ApiCatalogSchema),
  connectionTarget: route("GET", "/api/integrations/targets/:slug", empty, ProjectTarget),
  createSecret: route("POST", "/api/secrets", CreateSecretSchema, OkSchema.extend({ secret: SecretRefSchema.optional() })),
  rotateSecret: route("PUT", "/api/secrets/:secret", RotateSecretSchema, OkSchema),
  removeSecret: route("DELETE", "/api/secrets/:secret", RemoveSecretSchema, OkSchema),
  newIntegration: route("POST", "/api/integrations", NewIntegrationSchema, OkSchema),
  changeIntegration: route("PUT", "/api/integrations/:integration", ChangeIntegrationSchema, OkSchema),
  removeIntegration: route("DELETE", "/api/integrations/:integration", RemoveIntegrationSchema, OkSchema),
  grantApi: route("PUT", "/api/integrations/:integration/apps/:slug", GrantApiSchema, OkSchema),
  appConfig: route("GET", "/api/apps/:slug/config", empty, AppConfigSchema),
  setVariable: route("PUT", "/api/apps/:slug/variables/:name", PublicVariableSchema, OkSchema),
  removeVariable: route("DELETE", "/api/apps/:slug/variables/:name", z.strictObject({ revision: z.uuid() }), OkSchema),
  buckets: route("GET", "/api/buckets", ResourceQuery, z.strictObject({ buckets: z.array(TeamBucketSchema), projects: ResourceProjects.optional() })),
  grantBucket: route("PUT", "/api/buckets/:bucket/access", GrantResourceSchema, OkSchema),
  provisionBucket: route("POST", "/api/buckets/aws", ProvisionBucketSchema, OkSchema),
  addBucket: route("POST", "/api/buckets", AddBucketSchema, OkSchema),
  rotateBucket: route("PUT", "/api/buckets/:bucket", BucketKeyInput, OkSchema),
  deleteBucket: route("DELETE", "/api/buckets/:bucket", empty, OkSchema),
  senders: route("GET", "/api/senders", ResourceQuery, z.strictObject({ senders: z.array(TeamSenderSchema), projects: ResourceProjects.optional() })),
  grantSender: route("PUT", "/api/senders/:sender/access", GrantResourceSchema, OkSchema),
  senderDomains: route("POST", "/api/senders/domains", SenderKeyInput, MailDomainsSchema),
  addSender: route("POST", "/api/senders", AddSenderSchema, OkSchema),
  rotateSender: route("PUT", "/api/senders/:sender", SenderKeyInput, OkSchema),
  deleteSender: route("DELETE", "/api/senders/:sender", empty, OkSchema),
  services: route("GET", "/api/apps/:slug/services", empty, ServiceOverviewSchema),
  toggleService: route("PATCH", "/api/apps/:slug/services", serviceSwitch, OkSchema),
  mailDomains: route("POST", "/api/apps/:slug/email/domains", MailKeyInput, MailDomainsSchema),
  configureEmail: route("PUT", "/api/apps/:slug/email", ConfigureEmailSchema, OkSchema),
  testEmail: route("POST", "/api/apps/:slug/email/test", empty, ReceiptSchema),
  forgetEmail: route("DELETE", "/api/apps/:slug/email", empty, OkSchema),
  configureStorage: route("PUT", "/api/apps/:slug/storage", ConfigureStorageSchema, OkSchema),
  forgetStorage: route("DELETE", "/api/apps/:slug/storage", empty, OkSchema),
  jobs: route("GET", "/api/apps/:slug/jobs", empty, z.strictObject({
    jobs: z.array(JobStatusSchema), runs: z.array(JobRunSchema), health: JobHealthSchema.optional(),
  })),
  scriptExample: route("POST", "/api/apps/:slug/script-example", ScriptExampleSchema, ScriptExampleOutput),
  jobTests: route("GET", "/api/apps/:slug/job-tests/:revisionId", empty, JobTestsSchema),
  testJob: route("POST", "/api/apps/:slug/job-tests/:revisionId/:job", TestJobInput, TestedJobSchema),
  toggleJob: route("PATCH", "/api/apps/:slug/jobs/:job", change.extend({ enabled: z.boolean() }), OkSchema),
  monitorJob: route("PUT", "/api/apps/:slug/jobs/:job/monitor", change.extend({ expected: z.boolean() }), OkSchema),
  runJob: route("POST", "/api/apps/:slug/jobs/:job/run", change, JobRunSchema),
  review: route("GET", "/api/apps/:slug/review/:revisionId", empty, RevisionReviewSchema),
  discard: route("POST", "/api/apps/:slug/discard/:revisionId", z.strictObject({ version }), OkSchema),
  observation: route("POST", "/api/apps/:slug/observation/:revisionId",
    z.strictObject({ event: z.enum(["opened", "ready", "used"]) }), OkSchema),
  checks: route("GET", "/api/apps/:slug/checks", empty, z.strictObject({
    checks: z.array(z.strictObject({ revisionId: id, diagnostics })),
  })),
  checkout: route("GET", "/api/apps/:slug/checkout", empty, CheckoutSchema),
  checkoutDraft: route("GET", "/api/apps/:slug/checkout/:revisionId", empty,
    CheckoutSchema.extend({ baseRevisionId: id })),
  promote: route("POST", "/api/revisions/:revisionId/promote", activation, DeployResultSchema),
  rollback: route("POST", "/api/revisions/:revisionId/rollback", activation, DeployResultSchema),
  catalog: route("GET", "/api/connectors", empty, z.strictObject({ connectors: z.array(ConnectorSchema) })),
  connections: route("GET", "/api/connections", empty, z.strictObject({
    connections: z.array(UserConnectionSchema), inactive: z.array(connectorId).optional(),
  })),
  connect: route("PUT", "/api/connections/:connector", z.strictObject({
    credentials: record(z.string().min(1), z.string().min(1)).refine((v) => Object.keys(v).length > 0),
  }), OkSchema),
  disconnect: route("DELETE", "/api/connections/:connector", empty, OkSchema),
  discover: route("POST", "/api/connectors/discover", discovery, z.strictObject({ tools: z.array(ToolSchema) })),
  registerConnector: route("POST", "/api/connectors", discovery.extend({
    id: connectorId, name, tools: z.array(toolName).min(1),
  }), ConnectorSchema),
  frame: route("POST", "/api/apps/:slug/frame", z.strictObject({ revisionId: id }), z.strictObject({ url: z.httpUrl() })),
  audit: route("GET", "/api/apps/:slug/audit", empty, z.strictObject({ events: z.array(AuditEventSchema) })),
  problems: route("GET", "/api/apps/:slug/problems", empty, z.strictObject({ problems: z.array(ProblemSchema) })),
  data: route("GET", "/api/apps/:slug/data/:table", z.strictObject({
    revisionId: id.max(128).optional(),
    offset: z.int().min(0).max(10_000_000).optional(), limit: z.int().min(1).max(500).optional(),
    sort: identifier.optional(), direction: z.enum(["asc", "desc"]).optional(),
  }).refine(v => !!v.limit || Object.keys(v).every(key => key === "revisionId")),
    z.strictObject({ rows: z.array(jsonObject), total: z.int().nonnegative().optional() })),
  runtime: route("POST", "/api/apps/:slug/runtime", z.strictObject({
    revisionId: id, request: PortRequestSchema,
  }), PortResponseSchema),
};
export type Operation = keyof typeof routes;
export type Input<K extends Operation> = z.infer<(typeof routes)[K]["input"]>;
export type Output<K extends Operation> = z.infer<(typeof routes)[K]["output"]>;
