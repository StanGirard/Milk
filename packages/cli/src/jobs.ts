import { apiSource } from "../../core/src/api-snapshot.js";
import { identifier } from "../../core/src/index.js";
import { request } from "./api.js";
import { CliError, fail } from "./errors.js";
import { verifyJobs } from "./verify-jobs.js";
import { jobs } from "./workflow.js";

type Options = { enable?: string[]; disable?: string[]; test?: string; verify?: boolean; confirmPost?: boolean; ifVersion?: string };

export async function manageJobs(app: string | undefined, options: Options) {
  const { enable, disable, test, verify, confirmPost, ifVersion: pin } = options;
  if ([enable, disable, test, verify].filter(value => value !== undefined).length !== 1 || (confirmPost && (disable || verify))) {
    fail("USAGE", "Choose one operation: --enable <names...>, --disable <names...>, --test <name> or --verify.");
  }
  if (verify) return verifyJobs(app, pin);
  const names = [...new Set(test ? [test] : (enable ?? disable ?? []).flatMap(n => n.split(",")))];
  if (!names.length || names.length > 12 || names.some(name => !identifier.safeParse(name).success)) {
    fail("INVALID_JOB", "Choose up to 12 existing job names. List them with milk jobs <slug> --json.");
  }
  const state = await jobs(app);
  const { origin, slug, version, revisionId } = state;
  if (pin !== undefined && pin !== String(version)) fail("VERSION_CONFLICT", "The live version changed. Review milk jobs again.");
  if (!test && state.draft) fail("DRAFT_ONLY", "Use the live app address to change its schedule. Draft jobs can only be tested.");
  const selected = names.map(name => {
    const job = state.jobs.find(j => j.name === name);
    if (!job) fail("UNKNOWN_JOB", "Unknown job " + name + " on this revision. List jobs with milk jobs " + slug + " --json.");
    return job;
  });
  const posts = selected.filter(j => apiSource(j.definition.action)?.method === "POST").map(j => j.name);
  if (!disable && posts.length && !confirmPost) {
    fail("JOB_CONFIRM_POST", "Review external POST effects for " + posts.join(", ") + " and add --confirm-post.");
  }
  if (test) {
    const report = await request(origin, "jobTests", {}, { slug, revisionId }, undefined, { intent: "test" });
    if (report.version !== version || report.revisionId !== revisionId) fail("VERSION_CONFLICT", "Review this revision again.");
    const item = report.tests.find(t => t.name === test);
    if (item?.unavailable) fail("JOB_" + item.unavailable.toUpperCase(), "Job test unavailable (" + item.unavailable + "). Check " + state.studio);
    if (!item?.stamp) fail("OWNER_REQUIRED", "Testing requires the owner token and a compatible server. See " + state.studio);
    const result = await request(origin, "testJob", { version, stamp: item.stamp, confirm: true,
      ...(confirmPost && { confirmPost: true as const }) }, { slug, revisionId, job: test }, undefined, { intent: "test" });
    const { stamp, target, ...check } = result.test;
    if (check.status !== "passed") process.exitCode = 1;
    return { origin, slug, version, revisionId, draft: state.draft, test: check, persisted: false,
      next: check.status === "unknown" ? "Check the provider before retrying." : state.studio };
  }

  // Validate the entire selection before the first change. Each call checks
  // the live version again. Report partial progress if a grant was revoked.
  const applied: string[] = [];
  for (const job of names) {
    try {
      await request(origin, "toggleJob", { version, enabled: !!enable }, { slug, revisionId, job }, undefined,
        { intent: disable ? "disable" : confirmPost ? "enable-post" : "enable" });
      applied.push(job);
    } catch (reason) {
      if (!(reason instanceof CliError)) throw reason;
      fail(reason.code, job + ": " + reason.message + (applied.length ? " Applied: " + applied.join(", ") + "." : "") +
        " Review milk jobs " + slug + " --json.");
    }
  }
  const live = await request(origin, "jobs", {}, slug);
  const schedules = live.jobs.filter(job => names.includes(job.name)).map(({ name, enabled, nextRun }) => ({ name, enabled, nextRun }));
  if (schedules.length !== names.length || schedules.some(j => j.enabled !== !!enable)) {
    fail("VERSION_CONFLICT", "One or more schedules changed meanwhile. Review milk jobs " + slug + " --json.");
  }
  return { origin, slug, version, revisionId, schedules, studio: state.studio };
}
