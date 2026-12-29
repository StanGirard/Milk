import { z } from "zod";
import { identifier, ScriptActionSchema, SnapshotPathSchema } from "./project.js";
import { isJson, jsonObject, jsonValue } from "./records.js";

// Never expose stack traces, variable names or exceptions carrying source data.
export const ScriptFaultSchema = z.strictObject({
  line: z.int().min(1).max(16384), type: z.enum(["TypeError", "ReferenceError", "RangeError", "Error"]),
});
export type ScriptFault = z.infer<typeof ScriptFaultSchema>;
export const reportByteLimit = 65536;
export const JobSizeSchema = z.strictObject({
  bytes: z.int().gt(reportByteLimit), limit: z.literal(reportByteLimit),
});

export const ScriptExampleSchema = z.strictObject({
  code: ScriptActionSchema.shape.code, timezone: z.string().min(1).max(100),
  data: jsonValue.optional(), rows: z.array(jsonObject).max(500).optional(),
}).refine(value => (value.data === undefined || value.rows === undefined) &&
  isJson([value.data ?? null, value.rows ?? []], 32 * 1024));
export const ScriptExampleOutput = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), values: jsonObject }),
  z.strictObject({ ok: z.literal(false), error: z.enum(["JOB_RETURN", "JOB_BUSY", "JOB_SCRIPT", "JOB_SIZE", "JOB_TIMEOUT", "JOB_INPUT"]),
    fault: ScriptFaultSchema.optional(), size: JobSizeSchema.optional() }),
]);

export const JobProblemSchema = z.enum([
  "JOB_ACCESS", "JOB_BUSY", "JOB_CURRENCY", "JOB_FIELDS", "JOB_INPUT", "JOB_OUTCOME_UNKNOWN", "JOB_SENT",
  "JOB_PROVIDER", "JOB_RATE_LIMIT", "JOB_SIZE", "JOB_GRAPHQL", "JOB_RPC", "JOB_FAILED", "JOB_SCRIPT",
  "JOB_RETURN", "JOB_SOURCE_SIZE", "JOB_TIMEOUT", "TOO_MANY_ROWS", "JOB_FORMAT", "JOB_HTTP_400",
  "JOB_HTTP_404", "JOB_HTTP_405", "JOB_HTTP_406", "JOB_HTTP_415", "JOB_HTTP_422", "JOB_AUTH", "JOB_TOO_LARGE",
]);
export type JobProblem = z.infer<typeof JobProblemSchema>;

// Only metadata may be persisted or read by a CLI. The owner who starts
// a test may additionally see numeric and boolean outputs in the response.
const kind = z.enum(["number", "text", "boolean", "object", "array", "missing", "null"]);
const detail = z.strictObject({
  column: identifier, path: SnapshotPathSchema.optional(),
  expected: z.enum(["number", "text", "boolean", "json"]),
  actual: kind,
});
// Only paths from the saved mapping and structural information. No provider
// keys or arbitrary values, even in a size error on an entire response.
export const JobDiagnosticSchema = z.strictObject({
  detail: detail.optional(), fault: ScriptFaultSchema.optional(), size: JobSizeSchema.optional(),
  excerpt: z.array(z.strictObject({ path: SnapshotPathSchema, kind, count: z.int().nonnegative().optional() }))
    .min(1).max(6).optional(),
});
export type JobDiagnostic = z.infer<typeof JobDiagnosticSchema>;
export const JobFailureSchema = JobDiagnosticSchema.extend({ ok: z.literal(false), error: JobProblemSchema });
export type JobFailure = z.infer<typeof JobFailureSchema>;
export const JobResultSchema = z.discriminatedUnion("ok", [
  JobFailureSchema,
  z.strictObject({ ok: z.literal(true), rows: z.int().nonnegative(), columns: z.array(identifier).max(24) }),
]);
export type JobResult = z.infer<typeof JobResultSchema>;
const stamp = z.string().regex(/^[a-f0-9]{64}$/);
export const TestJobInput = z.strictObject({
  version: z.int().nonnegative(), stamp, confirm: z.literal(true), confirmPost: z.literal(true).optional(),
});
export type TestJob = z.infer<typeof TestJobInput>;
export const JobTestSchema = z.strictObject({
  name: identifier,
  status: z.enum(["untested", "running", "passed", "failed", "unknown", "stale"]),
  at: z.iso.datetime().optional(), durationMs: z.int().nonnegative().optional(), result: JobResultSchema.optional(),
  stamp: stamp.optional(), unavailable: z.enum(["access", "local", "busy"]).optional(),
  target: z.strictObject({ method: z.enum(["GET", "POST"]), url: z.string().max(1024), stream: z.boolean() }).optional(),
});
export type JobTest = z.infer<typeof JobTestSchema>;
export const JobTestsSchema = z.strictObject({
  revisionId: z.string().min(1), version: z.int().nonnegative(), tests: z.array(JobTestSchema).max(12),
});
export type JobTests = z.infer<typeof JobTestsSchema>;
export const TestedJobSchema = z.strictObject({
  test: JobTestSchema, sample: z.array(z.strictObject({ name: identifier, value: z.union([z.number(), z.boolean()]) })).max(24),
});
export type TestedJob = z.infer<typeof TestedJobSchema>;
