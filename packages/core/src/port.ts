import { z } from "zod";
import { isJson, jsonObject, jsonValue } from "./records.js";
import { connectionAlias, identifier, toolName } from "./project.js";

export const ReadySchema = z.strictObject({ type: z.literal("milk:ready"), v: z.literal(1) });
export type Ready = z.infer<typeof ReadySchema>;
export const ConnectSchema = z.strictObject({ type: z.literal("milk:connect"), v: z.literal(1) });
export type Connect = z.infer<typeof ConnectSchema>;

export const DbQuerySchema = z.strictObject({
  table: identifier,
  action: z.enum(["select", "insert", "update", "delete"]),
  columns: z.string().min(1).optional(),
  values: z.union([jsonObject, z.array(jsonObject)]).optional(),
  filters: z.array(z.strictObject({
    column: identifier, value: z.unknown().refine(isJson, "Expected lossless JSON"),
  })).optional(),
});
export type DbQuery = z.infer<typeof DbQuerySchema>;
export const ConnectionCallSchema = z.strictObject({
  alias: connectionAlias,
  tool: toolName,
  input: jsonObject,
});
export type ConnectionCall = z.infer<typeof ConnectionCallSchema>;

const id = z.string().min(1);
export const PortRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ id, op: z.literal("auth.user"), args: z.strictObject({}) }),
  z.strictObject({ id, op: z.literal("db.query"), args: DbQuerySchema }),
  z.strictObject({ id, op: z.literal("connections.call"), args: ConnectionCallSchema }),
]);
export type PortRequest = z.infer<typeof PortRequestSchema>;
export const ApiErrorSchema = z.strictObject({
  error: z.strictObject({ code: z.string().min(1), message: z.string() }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
export const PortResponseSchema = z.discriminatedUnion("ok", [
  z.strictObject({ id, ok: z.literal(true), data: jsonValue }),
  ApiErrorSchema.extend({ id, ok: z.literal(false) }),
]);
export type PortResponse = z.infer<typeof PortResponseSchema>;
