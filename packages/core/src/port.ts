import { z } from "zod";
import { AppCallSchema } from "./exchanges.js";
import { ApiCallSchema } from "./integrations.js";
import { VariableNameSchema } from "./secrets.js";
import { record, isPortJson, portData, portInput, portJsonError, portValues } from "./records.js";
import { FileIdSchema, ListFilesSchema, SendEmailSchema, UploadSchema } from "./services.js";
import { connectionAlias, identifier, toolName } from "./project.js";
import { isSeriesJob, operations } from "./trends.js";

export const ReadySchema = z.strictObject({ type: z.literal("milk:ready"), v: z.literal(1) });
export type Ready = z.infer<typeof ReadySchema>;
export const ConnectSchema = z.strictObject({ type: z.literal("milk:connect"), v: z.literal(1) });
export type Connect = z.infer<typeof ConnectSchema>;

export const DbQuerySchema = z.strictObject({
  table: identifier,
  action: z.enum(["select", "insert", "update", "delete", "aggregate", "increment", "series", "browse", "describe"]),
  series: z.strictObject({
    operation: z.enum(operations), column: identifier.optional(), job: z.string().refine(isSeriesJob).optional(),
    mode: z.enum(["metric", "daily", "points"]), days: z.literal([7, 30, 90]).optional(),
    compare: z.boolean().optional(), points: z.int().min(2).max(90).optional(),
  }).refine(s => {
    if (s.mode === "points") return !!s.points && !!s.column && s.operation === "latest" && !s.days && s.compare === undefined;
    return !s.points && (s.operation === "count" ? !s.column : !!s.column) &&
      (s.mode === "daily" ? !!s.days && !s.compare : !s.compare || !!s.days || s.operation === "latest");
  }).optional(),
  browse: z.strictObject({
    columns: z.array(identifier).min(1).max(12), includeId: z.boolean().optional(),
    offset: z.int().min(0).max(10_000_000), limit: z.int().min(1).max(50),
    sort: identifier.optional(), descending: z.boolean().optional(),
    search: z.string().max(128).refine(s => !s.includes("\0")).optional(), filter: identifier.optional(),
  }).refine(b => new Set(b.columns).size === b.columns.length &&
    (!b.sort || b.columns.includes(b.sort)) && (!b.filter || b.columns.includes(b.filter))).optional(),
  page: z.strictObject({
    offset: z.int().min(0).max(10_000_000), limit: z.int().min(1).max(1000),
    order: z.array(z.strictObject({ column: identifier, ascending: z.boolean() })).max(8).optional(),
  }).optional(),
  increment: z.strictObject({
    id: z.uuid(), column: identifier, by: z.number(), min: z.number().optional(), max: z.number().optional(),
    append: z.strictObject({ table: identifier, values: portInput }).optional(),
  }).optional(),
  metrics: record(identifier, z.union([z.literal("count"), z.strictObject({
    op: z.enum(["sum", "avg", "min", "max"]), column: identifier,
  })])).refine(metrics => Object.keys(metrics).length > 0 && Object.keys(metrics).length <= 16 &&
    !["group", "constructor", "prototype"].some(k => Object.hasOwn(metrics, k))).optional(),
  groupBy: identifier.optional(),
  window: z.strictObject({
    column: identifier, from: z.union([z.string().max(512), z.number()]), to: z.union([z.string().max(512), z.number()]),
  }).optional(),
  columns: z.string().min(1).optional(),
  values: portValues.optional(),
  filters: z.array(z.strictObject({
    column: identifier, value: z.unknown(),
  })).refine(isPortJson, portJsonError).optional(),
}).refine(q => (q.page === undefined || q.action === "select") &&
  (q.action !== "describe" || Object.keys(q).length === 2) &&
  (q.action === "series" ? !!q.series && !q.filters && !q.values && !q.columns : !q.series) &&
  (q.action === "browse" ? !!q.browse && !q.filters && !q.values && !q.columns : !q.browse) &&
  (q.action === "increment" ? !!q.increment && !q.filters && !q.values : !q.increment) &&
  (q.action === "aggregate" ? !!q.metrics && !q.values && !q.columns : !q.metrics && !q.groupBy && !q.window));
export type DbQuery = z.infer<typeof DbQuerySchema>;
export const ConnectionCallSchema = z.strictObject({
  alias: connectionAlias,
  tool: toolName,
  input: portInput,
});
export type ConnectionCall = z.infer<typeof ConnectionCallSchema>;

export const ProblemReportSchema = z.strictObject({
  message: z.string().min(1).max(1000),
  file: z.string().max(2000).optional(),
  line: z.int32().positive().optional(),
});
export type ProblemReport = z.infer<typeof ProblemReportSchema>;

const id = z.string().min(1);
export const UnwatchSchema = z.strictObject({ type: z.literal("milk:unwatch"), v: z.literal(1), id });
export const PortRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ id, op: z.literal("auth.user"), args: z.strictObject({}) }),
  z.strictObject({ id, op: z.literal("db.query"), args: DbQuerySchema }),
  z.strictObject({ id, op: z.literal("db.watch"), args: z.strictObject({
    table: identifier, cursor: z.union([z.literal("0"), z.uuid()]).optional(),
  }) }),
  z.strictObject({ id, op: z.literal("connections.call"), args: ConnectionCallSchema }),
  z.strictObject({ id, op: z.literal("env.get"), args: z.strictObject({ name: VariableNameSchema }) }),
  z.strictObject({ id, op: z.literal("api.call"), args: ApiCallSchema }),
  z.strictObject({ id, op: z.literal("apps.call"), args: AppCallSchema }),
  z.strictObject({ id, op: z.literal("services.status"), args: z.strictObject({}) }),
  z.strictObject({ id, op: z.literal("email.send"), args: SendEmailSchema }),
  z.strictObject({ id, op: z.literal("storage.upload"), args: UploadSchema }),
  z.strictObject({ id, op: z.literal("storage.list"), args: ListFilesSchema }),
  z.strictObject({ id, op: z.literal("storage.get"), args: FileIdSchema }),
  z.strictObject({ id, op: z.literal("storage.remove"), args: FileIdSchema }),
  z.strictObject({ id, op: z.literal("app.report"), args: ProblemReportSchema }),
]);
export type PortRequest = z.infer<typeof PortRequestSchema>;
export const ApiErrorSchema = z.strictObject({
  error: z.strictObject({ code: z.string().min(1), message: z.string() }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
export const PortResponseSchema = z.discriminatedUnion("ok", [
  z.strictObject({ id, ok: z.literal(true), data: portData }),
  ApiErrorSchema.extend({ id, ok: z.literal(false) }),
]);
export type PortResponse = z.infer<typeof PortResponseSchema>;
