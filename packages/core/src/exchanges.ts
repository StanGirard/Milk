import { z } from "zod";
import { dynamic } from "./actions.js";
import { ApiNameSchema } from "./integrations.js";
import type { DatabaseSchema, Job } from "./project.js";
import { isJson, portInput, record } from "./records.js";

// An export is a server-side recipe. The consuming project sees the public
// signature only. It never chooses the table, columns or filters at runtime.
export const AppAliasSchema = ApiNameSchema;
const field = AppAliasSchema.refine(key => !["id", "user_id", "created_at"].includes(key));
const scalar = z.union([z.string().max(2048).regex(/^[^\0]*$/), z.number(), z.boolean(), z.null()]);
const count = (values: object) => Object.keys(values).length;
const table = AppAliasSchema;
const textId = z.string().min(1).max(128).regex(/^[^\0]*$/);
const modes = { interactive: z.boolean(), scheduled: z.boolean() };
const key = z.string().regex(/^[\w./:-]{1,128}$/);

export const AppExportSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("metric"), table, aggregate: z.enum(["count", "sum", "avg", "min", "max"]),
    column: field.optional(), where: record(field, scalar).refine(items => count(items) > 0 && count(items) <= 16).optional(),
  }),
  z.strictObject({
    type: z.literal("insert"), table,
    fields: z.array(field).min(1).max(24).refine(items => new Set(items).size === items.length),
  }),
]);
export type AppExport = z.infer<typeof AppExportSchema>;
export const AppExportsSchema = record(AppAliasSchema, AppExportSchema).refine(entries => count(entries) <= 32);

const link = { source: textId, operation: AppAliasSchema, contract: z.uuid(), ...modes };
export const AppImportSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...link, type: z.literal("metric") }),
  z.strictObject({ ...link, type: z.literal("insert"),
    fields: record(field, z.enum(["text", "number", "boolean"])).refine(items => count(items) > 0 && count(items) <= 24),
  }),
]).refine(action => action.type === "insert" ? action.interactive && !action.scheduled : action.interactive || action.scheduled);
export type AppImport = z.infer<typeof AppImportSchema>;
export const AppImportsSchema = record(AppAliasSchema, AppImportSchema).refine(entries => count(entries) <= 32);

export const AppCallSchema = z.strictObject({
  name: AppAliasSchema, input: portInput.refine(value => isJson(value, 32 * 1024)), idempotencyKey: key.optional(),
});
export type AppCall = z.infer<typeof AppCallSchema>;
const sample = z.strictObject({ value: z.number() });
const receipt = z.strictObject({ id: textId });
export const AppResultSchema = z.union([sample.extend({ simulated: z.boolean() }), receipt.extend({ simulated: z.boolean() })]);
export type AppResult = z.infer<typeof AppResultSchema>;

export function appFixture(action: AppImport, value: unknown): AppResult | undefined {
  const parsed = (action.type === "metric" ? sample : receipt).safeParse(value);
  if (parsed.success) return { ...parsed.data, simulated: true };
}

export function exportIssue(operation: AppExport, schema?: DatabaseSchema) {
  const { table } = operation;
  const source = schema && Object.hasOwn(schema.tables, table) ? schema.tables[table] : undefined;
  if (!source || source.visibility === "personal") {
    return operation.type === "insert" ? "Select a team table for this command." : "Select a team or report table to share a metric.";
  }
  const columns = source.columns;
  if (operation.type === "insert") {
    if (source.visibility !== "team") return "App commands can only insert into a team table.";
    if (operation.fields.some(name => !Object.hasOwn(columns, name) || columns[name] === "json")) {
      return "Use declared text, number or boolean fields for commands.";
    }
  } else {
    if (operation.aggregate === "count" ? operation.column !== undefined :
      !operation.column || columns[operation.column] !== "number") {
      return "Omit the column for count and choose a numeric column for other metrics.";
    }
    for (const [name, value] of Object.entries(operation.where ?? {})) {
      const kind = columns[name];
      if (!Object.hasOwn(columns, name) || kind === "json" ||
          (value !== null && typeof value !== (kind === "text" ? "string" : kind))) {
        return "Use a declared scalar column and its matching type for each fixed filter.";
      }
    }
  }
}

export function appInputIssue(action: AppImport, input: Record<string, unknown>, idempotencyKey?: unknown, complete = true) {
  if (!action.interactive) return "This action is reserved for scheduled jobs.";
  if (action.type === "metric") {
    if (count(input) || idempotencyKey !== undefined) return "Metrics accept no fields or idempotency key.";
    return;
  }
  if (idempotencyKey !== dynamic && !key.safeParse(idempotencyKey).success) {
    return "Provide a stable idempotencyKey for this command and reuse it only for the same submission.";
  }
  if (complete && !Object.values(input).includes(dynamic) && !isJson(input, 32 * 1024)) {
    return "Provide a JSON object up to 32 KiB.";
  }
  if (complete) {
    const missing = Object.keys(action.fields).filter(name => !Object.hasOwn(input, name));
    if (missing.length) return "Provide the missing fields " + missing.join(", ").slice(0, 256) + ".";
  }
  for (const [name, value] of Object.entries(input)) {
    if (!Object.hasOwn(action.fields, name)) return "Remove unknown command fields.";
    if (value === dynamic) continue;
    const type = action.fields[name];
    if (typeof value !== (type === "text" ? "string" : type)) return "Use " + type + " for " + name + ".";
    if (typeof value === "string" && (value.length > 4096 || value.includes("\0"))) {
      return "Limit " + name + " to 4096 characters without null bytes.";
    }
  }
}

export function appJobIssue(job: Job, imports?: Record<string, AppImport>) {
  const { action } = job;
  if (action.type !== "app_snapshot") return;
  const source = imports && Object.hasOwn(imports, action.app) ? imports[action.app] : undefined;
  if (!source) return "Declare " + action.app + " in services.imports.";
  if (source.type !== "metric" || !source.scheduled) return "Choose a shared metric authorized for scheduled jobs.";
}

const target = z.strictObject({ id: textId, ownerId: textId });
export const AppExchangeProjectSchema = target.extend({
  slug: z.string().min(1), name: z.string(), ownerName: z.string(),
});
export type AppExchangeProject = z.infer<typeof AppExchangeProjectSchema>;
export const GrantExchangeSchema = z.strictObject({
  revisionId: textId, version: z.int().positive(), operation: AppAliasSchema,
  target, ...modes, revision: z.uuid().optional(),
});
export type GrantExchange = z.infer<typeof GrantExchangeSchema>;
const offer = z.strictObject({ project: AppExchangeProjectSchema, definition: AppImportSchema });
const event = z.strictObject({
  operation: AppAliasSchema, peer: z.string(), direction: z.enum(["in", "out"]),
  mode: z.enum(["interactive", "scheduled"]), createdAt: z.iso.datetime(), status: z.enum(["ok", "failed", "replayed"]),
});
export const AppExchangeCatalogSchema = z.strictObject({
  project: AppExchangeProjectSchema, revisionId: textId, version: z.int().nonnegative(),
  projects: z.array(AppExchangeProjectSchema), exports: AppExportsSchema,
  grants: z.array(offer.extend({ revision: z.uuid() })), offers: z.array(offer), events: z.array(event),
});
export type AppExchangeCatalog = z.infer<typeof AppExchangeCatalogSchema>;
export const AppExchangeReviewSchema = z.strictObject({
  name: AppAliasSchema, definition: AppImportSchema, status: z.enum(["missing", "changed", "ready", "simulated"]),
  fixture: z.enum(["missing", "invalid", "ready"]),
});
export type AppExchangeReview = z.infer<typeof AppExchangeReviewSchema>;
