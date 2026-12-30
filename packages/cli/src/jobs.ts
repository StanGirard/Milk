import { apiSource } from "../../core/src/api-snapshot.js";
import { identifier, type JobTest } from "../../core/src/index.js";
import { request } from "./api.js";
import { CliError, fail } from "./errors.js";
import { verifyJobs } from "./verify-jobs.js";
import { jobs } from "./workflow.js";

type Options = { enable?: string[]; disable?: string[]; test?: string; testAll?: boolean; verify?: boolean;
  expect?: string[]; track?: string; untrack?: string; confirmPost?: boolean; ifVersion?: string };

export async function manageJobs(app: string | undefined, options: Options) {
  const { enable, disable, test, testAll, verify, track, untrack, confirmPost, ifVersion: pin } = options;
  const monitor = track ?? untrack;
  if ([enable, disable, test, testAll, verify, track, untrack].filter(value => value !== undefined).length !== 1 ||
      (confirmPost && !(enable || test)) || (options.expect && !verify)) {
    fail("USAGE", "Choose one operation: --enable, --disable, --track, --untrack, --test, --test-all or --verify. Use --expect with --verify and --confirm-post only with a named test or activation.");
  }
  if (verify) return verifyJobs(app, pin, options.expect);
  const names = [...new Set(monitor ? [monitor] : test ? [test] : (enable ?? disable ?? []).flatMap(n => n.split(",")))];
  if (!testAll && (!names.length || names.length > 12 || names.some(name => !identifier.safeParse(name).success))) {
    fail("INVALID_JOB", "Choose up to 12 existing job names. List them with milk jobs <slug> --json.");
  }
  const state = await jobs(app, "manage");
  const { origin, slug, version, revisionId } = state;
  if (pin !== undefined && pin !== String(version)) fail("VERSION_CONFLICT", "The live version changed. Review milk jobs again.");
  if (testAll) return testReadOnly(state);
  if (!test && state.draft) fail("DRAFT_ONLY", "Use the live app address to change its schedule. Draft jobs can only be tested.");
  const selected = names.map(name => {
    const job = state.jobs.find(j => j.name === name);
    if (!job) fail("UNKNOWN_JOB", "Unknown job " + name + " on this revision. List jobs with milk jobs " + slug + " --json.");
    return job;
  });
  if (monitor) {
    if (!state.health || selected[0].definition.action.type === "update") {
      fail("INVALID_JOB", "Choose a report source on a server with monitoring support.");
    }
    await request(origin, "monitorJob", { version, expected: !!track }, { slug, revisionId, job: monitor }, undefined,
      { intent: track ? "track" : "untrack" });
    const updated = await jobs(app, "manage");
    if (updated.version !== version || updated.revisionId !== revisionId ||
        updated.health?.sources.find(item => item.name === monitor)?.expected !== !!track) {
      fail("VERSION_CONFLICT", "The monitored sources changed. Review milk jobs again.");
    }
    return updated;
  }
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

type TestStatus = "passed" | "failed" | "unknown" | "skipped" | "unavailable";
type Check = Pick<JobTest, "name" | "result" | "durationMs" | "unavailable"> & {
  status: TestStatus; reason?: string;
};

// Test only the selected, pinned revision. Reserve and run sequentially so
// one provider cannot receive a burst. Never re-send an uncertain request.
async function testReadOnly(state: Awaited<ReturnType<typeof jobs>>) {
  const { origin, slug, version, revisionId, draft, studio } = state;
  const report = await request(origin, "jobTests", {}, { slug, revisionId }, undefined, { intent: "test" });
  if (report.version !== version || report.revisionId !== revisionId) fail("VERSION_CONFLICT", "Review this revision again.");
  const definitions = new Map(state.jobs.map(j => [j.name, j.definition.action]));
  if (report.tests.length !== definitions.size || new Set(report.tests.map(t => t.name)).size !== definitions.size ||
      report.tests.some(item => !definitions.has(item.name))) {
    fail("VERSION_CONFLICT", "The scheduled tasks changed. Review milk jobs again.");
  }
  if (report.tests.some(t => !t.stamp && !t.unavailable)) {
    fail("OWNER_REQUIRED", "Testing requires the owner token and a compatible server. See " + studio);
  }
  async function check(item: JobTest): Promise<Check> {
    const { name, target, stamp, unavailable } = item;
    if (target?.method === "POST" || apiSource(definitions.get(name)!)?.method === "POST") {
      return { name, status: "skipped", reason: "confirm_post" };
    }
    if (unavailable || !stamp) return { name, status: "unavailable", unavailable };
    if (item.status === "unknown" || item.status === "running") return { name, status: "unknown", reason: item.status };
    try {
      const { test } = await request(origin, "testJob", { version, stamp, confirm: true },
        { slug, revisionId, job: name }, undefined, { intent: "test" });
      if (test.name !== name) fail("BAD_RESPONSE", "Unexpected test result.");
      const { status, durationMs, result } = test;
      return { name, status: status === "passed" || status === "failed" ? status : "unknown", durationMs, result };
    } catch (reason) {
      if (!(reason instanceof CliError)) throw reason;
      if (["JOB_BUSY", "JOB_ACCESS", "JOB_TEST_CHANGED", "INVALID_JOB"].includes(reason.code)) {
        return { name, status: "unavailable", reason: reason.code };
      }
      throw reason;
    }
  }
  const tests: Check[] = [];
  const summary = { passed: 0, failed: 0, unknown: 0, skipped: 0, unavailable: 0 };
  for (const item of report.tests) {
    const result = await check(item);
    tests.push(result);
    summary[result.status]++;
  }
  const latest = await request(origin, "detail", {}, slug);
  if (latest.version !== version || (!draft && latest.revisionId !== revisionId)) {
    fail("VERSION_CONFLICT", "The version changed during testing. Review results on the tested revision in " + studio);
  }
  if (summary.failed || summary.unknown || summary.unavailable) process.exitCode = 1;
  return { origin, slug, version, revisionId, draft, tests, summary, persisted: false, studio };
}
