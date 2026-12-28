import { z } from "zod";
import { isPortJson, portData, portInput, portJsonError, portValues } from "./records.js";
import { FileIdSchema, ListFilesSchema, SendEmailSchema, UploadSchema } from "./services.js";
import { connectionAlias, identifier, toolName } from "./project.js";

export const ReadySchema = z.strictObject({ type: z.literal("milk:ready"), v: z.literal(1) });
export type Ready = z.infer<typeof ReadySchema>;
export const ConnectSchema = z.strictObject({ type: z.literal("milk:connect"), v: z.literal(1) });
export type Connect = z.infer<typeof ConnectSchema>;

export const DbQuerySchema = z.strictObject({
  table: identifier,
  action: z.enum(["select", "insert", "update", "delete"]),
  columns: z.string().min(1).optional(),
  values: portValues.optional(),
  filters: z.array(z.strictObject({
    column: identifier, value: z.unknown(),
  })).refine(isPortJson, portJsonError).optional(),
});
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
export const PortRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ id, op: z.literal("auth.user"), args: z.strictObject({}) }),
  z.strictObject({ id, op: z.literal("db.query"), args: DbQuerySchema }),
  z.strictObject({ id, op: z.literal("connections.call"), args: ConnectionCallSchema }),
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
