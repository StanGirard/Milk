import type { JobStatus, JobRun, SourceHealth } from "./api.js";
import { schedule } from "./schedules.js";

type Slot = Pick<JobRun, "running" | "scheduledAt" | "error" | "rows">;

// Only scheduled receipts for this release and activation can enter here.
// Compare the slot in its own timezone, never the arrival time of a response.
export function scheduleStatus(job: JobStatus, last: Slot | undefined, now: number,
  truncated = false): SourceHealth["status"] {
  if (!job.enabled) return "paused";
  if (!job.nextRun) return "unscheduled";
  if (last?.running) return "pending";
  if (last && last.error !== null) {
    if (last.error === "JOB_AUTH" || last.error === "JOB_ACCESS") return "denied";
    return last.error === "JOB_OUTCOME_UNKNOWN" ? "unknown" : "failed";
  }
  const next = Date.parse(job.nextRun);
  if (!Number.isFinite(next)) return "unknown";
  // A worker can still be collecting a report for up to one minute.
  if (next <= now) return now - next >= 60_000 ? "stale" : "pending";
  if (!last) return truncated ? "unknown" : "pending";
  try {
    const previous = schedule(job.definition).previousRuns(1, new Date(next))[0];
    const slot = Date.parse(last.scheduledAt);
    if (!previous || !Number.isFinite(slot) || slot > now || slot >= next) return "unknown";
    if (slot < previous.getTime()) return "stale";
    if (slot !== previous.getTime()) return "unknown";
  } catch { return "unknown"; }
  return job.definition.action.type !== "update" && !last.rows ? "empty" : "passed";
}
