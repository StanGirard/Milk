import { z } from "zod";
import { identifier, JobProblemSchema, SlugSchema, type AppDetail } from "../../core/src/index.js";
import { scheduleStatus } from "../../core/src/job-health.js";
import { appUrl, request } from "./api.js";
import { CliError, fail } from "./errors.js";
import { currentOrigin } from "./workflow.js";

type Count = { countStatus: "ok"; tableRows: number } | { countStatus: "denied" | "unknown"; tableRows: null };
const aggregate = z.tuple([z.strictObject({ total: z.int().nonnegative() })]);
function changed(): never {
  fail("VERSION_CONFLICT", "The live version changed. Check milk jobs <slug> --json before verifying again.");
}

function unavailable(code?: string): Count {
  if (code === "STALE_REVISION" || code === "VERSION_CONFLICT") changed();
  const denied = code === "FORBIDDEN" || code === "UNAUTHORIZED" || code === "ACCESS_DENIED";
  return { countStatus: denied ? "denied" : "unknown", tableRows: null };
}

// Ask for exactly one aggregate. Neither provider data nor even a sample
// row from a report should reach this command.
async function count(origin: string, app: AppDetail, table: string): Promise<Count> {
  if (app.database !== "ready" || !app.tables.includes(table)) return unavailable();
  const id = "count-" + table;
  try {
    const result = await request(origin, "runtime", {
      revisionId: app.revisionId, request: { id, op: "db.query", args: { action: "aggregate", table, metrics: { total: "count" } } },
    }, app.slug, undefined, { liveVersion: app.version });
    if (result.id !== id) return unavailable();
    if (!result.ok) return unavailable(result.error.code);
    const parsed = aggregate.safeParse(result.data);
    return parsed.success ? { countStatus: "ok", tableRows: parsed.data[0].total } : unavailable();
  } catch (reason) {
    if (!(reason instanceof CliError)) throw reason;
    return unavailable(reason.code);
  }
}

export async function verifyJobs(value: string | undefined, pin?: string, requireNames: string[] = []) {
  const required = new Set(requireNames.flatMap(name => name.split(",")));
  if (required.size > 12 || [...required].some(name => !identifier.safeParse(name).success)) {
    fail("INVALID_JOB", "Specify up to 12 expected job names.");
  }
  if (!value || (pin !== undefined && (!/^[1-9]\d*$/.test(pin) || !Number.isSafeInteger(Number(pin))))) {
    fail("USAGE", "Use milk jobs <slug> --verify [--if-version <positive integer>].");
  }
  const target = SlugSchema.safeParse(value).success ? { origin: currentOrigin(), slug: value } : appUrl(value);
  if ("previewId" in target && target.previewId) fail("DRAFT_ONLY", "Only a live app has scheduled runs. Pass its slug.");
  const { origin, slug } = target;
  if (!SlugSchema.safeParse(slug).success) fail("INVALID_SLUG", "Use the live app slug.");
  async function live() {
    const app = await request(origin, "detail", {}, slug);
    if (app.slug !== slug) fail("BAD_RESPONSE", "The server returned a different app.");
    if (app.role === "viewer") fail("FORBIDDEN", "Verifying schedules requires an app owner or editor.");
    if (app.ownerDisabled) fail("OWNER_DISABLED", "Scheduled jobs require an active app owner.");
    if (!app.version) fail("DRAFT_ONLY", "Publish the app before verifying its schedules.");
    if (pin !== undefined && String(app.version) !== pin) changed();
    return app;
  }

  const app = await live();
  const { version, revisionId } = app;
  const snapshot = await request(origin, "jobs", {}, slug);
  if (snapshot.runs.some(run => run.version > version)) changed();
  if (snapshot.jobs.length > 12 || new Set(snapshot.jobs.map(job => job.name)).size !== snapshot.jobs.length) {
    fail("BAD_RESPONSE", "Unexpected list of schedules.");
  }
  const { health } = snapshot;
  if (health && (health.version !== version || health.revisionId !== revisionId)) changed();
  const sources = new Map(health?.sources.map(source => [source.name, source]));
  if (health && (sources.size !== health.sources.length || sources.size !== snapshot.jobs.length ||
      snapshot.jobs.some(job => !sources.has(job.name)))) fail("BAD_RESPONSE", "Incomplete source status.");
  for (const source of sources.values()) if (source.expected) required.add(source.name);
  const now = health ? Date.parse(health.checkedAt) : Date.now();
  const tables = new Set(snapshot.jobs.map(job => job.definition.action.table));
  const counts = new Map(await Promise.all([...tables].map(async table => [table, await count(origin, app, table)] as const)));
  // A promotion, rollback or permission change can race an otherwise valid
  // count. Never print a partial report under the wrong identity or version.
  const final = await live();
  if (final.version !== version || final.revisionId !== revisionId) changed();
  if (final.role !== app.role) fail("FORBIDDEN", "Your app role changed during verification. Check milk whoami --json.");

  const runs = snapshot.runs.filter(run => run.trigger === "schedule" && run.version === version)
    .sort((a, b) => Date.parse(b.scheduledAt) - Date.parse(a.scheduledAt) || Date.parse(b.startedAt) - Date.parse(a.startedAt));
  // The endpoint returns the latest 40 runs across the app. Reaching an
  // earlier release still gives complete coverage for this version.
  const truncated = snapshot.runs.length >= 40 && snapshot.runs.every(run => run.version === version);
  const summary = { active: 0, passed: 0, pending: 0, paused: 0, unscheduled: 0, stale: 0, failed: 0, denied: 0, unknown: 0, empty: 0 };
  const jobs = snapshot.jobs.map(job => {
    const { name, nextRun } = job;
    const table = job.definition.action.table;
    const rows = counts.get(table)!;
    const source = sources.get(name);
    // A null receipt after reactivation is intentional. Do not fall back
    // to the old run history in that case.
    const last = source ? source.lastScheduled ?? undefined : runs.find(run => run.name === name);
    const slot = scheduleStatus(job, last, now, !source && truncated);
    const state = slot !== "passed" ? slot : rows.countStatus !== "ok" ? rows.countStatus :
      job.definition.action.type !== "update" && !rows.tableRows ? "empty" as const : "passed" as const;
    summary[state]++;
    if (state !== "paused" && state !== "unscheduled") summary.active++;
    return { name, table, status: state, nextRun, ...rows,
      ...((source || required.size) && { expected: required.has(name), lastSuccessAt: source?.lastSuccessAt }),
      lastScheduled: last ? {
        scheduledAt: last.scheduledAt, startedAt: last.startedAt, rows: last.rows,
        ...(last.running && { running: true }),
        ...(!last.running && (last.error !== "JOB_OUTCOME_UNKNOWN" || last.durationMs) && { durationMs: last.durationMs }),
        error: last.error === null || last.running ? null : JobProblemSchema.safeParse(last.error).data ?? "UNKNOWN_ERROR",
      } : null };
  });
  const missing = [...required].filter(name => !jobs.some(job => job.name === name));
  const delivered = jobs.filter(job => required.has(job.name) && job.status === "passed").length;
  const coverage = health || required.size ? { expected: required.size, passed: delivered, missing } : undefined;
  const verified = summary.active > 0 && summary.passed === summary.active && delivered === required.size;
  const studio = origin + "/studio/" + slug + "#taches";
  if (!verified) process.exitCode = 1;
  return { origin, slug, version, revisionId, checkedAt: new Date(now).toISOString(), verified, summary, jobs, studio, ...(coverage && { coverage }),
    ...(!verified && { error: summary.active ? {
      code: "JOBS_UNVERIFIED", message: "Some active schedules or expected sources are unverified. Review " + studio + ".",
    } : { code: "NO_ACTIVE_JOBS", message: "There are no active schedules to verify. Review " + studio + "." } }),
  };
}
