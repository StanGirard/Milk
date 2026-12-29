import { JobFailureSchema, JobProblemSchema, type JobFailure, type JobProblem } from "../../../../packages/core/src/index.js";
import { ServiceError } from "../services/common.js";
import { ProjectionError } from "./execute.js";
import { ReportSizeError, ScriptError } from "./script.js";

function codeFor(reason: unknown, fallback: JobProblem): JobProblem {
  if (reason instanceof ServiceError) {
    const mapped = JobProblemSchema.safeParse(reason.code.replace(/^API_HTTP_/, "JOB_HTTP_"));
    if (mapped.success) return mapped.data;
    if (reason.code === "API_ACCESS") return "JOB_AUTH";
    if (reason.code === "API_FORMAT") return "JOB_FORMAT";
    if (reason.code === "API_TOO_LARGE") return "JOB_TOO_LARGE";
    if (reason.code === "API_OUTCOME_UNKNOWN") return "JOB_OUTCOME_UNKNOWN";
    if (reason.code === "API_SENT") return "JOB_SENT";
    if (reason.code === "API_INPUT") return "JOB_INPUT";
    if (reason.status === 403 || reason.status === 409) return "JOB_ACCESS";
    if (reason.status === 429) return "JOB_RATE_LIMIT";
    return "JOB_PROVIDER";
  }
  if (reason instanceof RangeError && reason.message === "TOO_MANY_ROWS") return "TOO_MANY_ROWS";
  const sql = reason instanceof Error && "code" in reason ? reason.code : undefined;
  return sql === "57014" || sql === "55P03" ? "JOB_TIMEOUT" : fallback;
}

// Checks and real executions share the same allowlist. Raw response data,
// exception messages and worker stacks never enter a receipt or a run.
export function diagnostic(reason: unknown, fallback: JobProblem = "JOB_FAILED"): JobFailure {
  if (reason instanceof ProjectionError) return JobFailureSchema.parse({ ok: false, ...reason.issue });
  if (reason instanceof ScriptError) return { ok: false, error: "JOB_SCRIPT", fault: reason.fault };
  if (reason instanceof ReportSizeError) return { ok: false, error: "JOB_SIZE", size: reason.size };
  return { ok: false, error: codeFor(reason, fallback) };
}
