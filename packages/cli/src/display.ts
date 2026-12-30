import { stripVTControlCharacters } from "node:util";
import { hasArchiveCredential } from "../../core/src/credential.js";
import { JobProblemSchema, type AppSummary, type DeployResult, type Diagnostic, type JobDiagnostic,
  type JobHealth, type JobRun, type JobTest, type ReleaseSchedule } from "../../core/src/index.js";
import type { listBlocks } from "../../kit/src/catalog.js";
import type { share } from "./share.js";
import type { verifyJobs } from "./verify-jobs.js";
import type { check, deploy, jobs, listApps, status } from "./workflow.js";

type Report<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>;
type Test = Pick<JobTest, "name" | "durationMs" | "result" | "unavailable"> & { status: string; reason?: string };
type Schedule = Pick<ReleaseSchedule, "name" | "enabled" | "nextRun"> & Partial<Pick<ReleaseSchedule, "reason">>;
type JobReport = Report<typeof jobs> | Report<typeof verifyJobs> | ({
  slug: string; version: number; revisionId: string; origin: string; draft?: boolean;
} & ({ test: Test } | { tests: Test[]; persisted: boolean } | { schedules: Schedule[] }));
type Release = DeployResult & {
  stableUrl: string; needsCheckout: boolean; jobsWarning?: string; testJobs?: string;
  warnings?: string[]; skippedBinaryAssets?: string[];
};

// Only render selected metadata. Strip terminal commands, line breaks and
// direction overrides from individual fields before adding our own styling.
function clean(value: string) {
  if (value.length > 4096) return "[long value omitted]";
  const text = stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim();
  if ((process.env.MILK_TOKEN && text.includes(process.env.MILK_TOKEN)) || hasArchiveCredential("output", text) ||
      /\bBearer\s+\S+|:\/\/[^/\s]+@/i.test(text)) return "[redacted]";
  return text.replace(/(https?:\/\/[^\s?#]+)([?#]\S*)/gi, (url, path, tail) =>
    /^(?:(?:\?revision=[\w-]{1,128})?#(?:taches|api|acces)|\?v=[1-9]\d{0,14})$/.test(tail) ||
    (/\/studio\/[a-z][a-z0-9-]*$/.test(path) && /^\?revision=[\w-]{1,128}$/.test(tail)) ? url : path);
}

function cells(text: string) {
  return [...text].reduce((n, c) => n + (/\p{Mark}/u.test(c) ? 0 :
    /[\p{Extended_Pictographic}\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(c) ? 2 : 1), 0);
}

function clip(text: string, width: number) {
  if (cells(text) <= width) return text;
  let prefix = "";
  for (const char of text) {
    if ((width -= cells(char)) < 1) break;
    prefix += char;
  }
  return prefix + "…";
}

function revision(id: string) {
  return /^[a-zA-Z0-9][\w-]{0,127}$/.test(id) && clean(id) === id ? id : "";
}

function link(origin: string, slug: string, draft?: string) {
  const url = URL.parse(origin);
  const id = draft && revision(draft);
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password ||
      !/^[a-z][a-z0-9-]*$/.test(slug) || (draft && !id)) return "[invalid app link]";
  return clean(url.origin + "/apps/" + slug + (id ? "/preview/" + id : ""));
}

const visibility = (app: Pick<AppSummary, "public" | "passwordProtected">) =>
  app.passwordProtected ? "Protected" : app.public === undefined ? "—" : app.public ? "Public" : "Private";
const instant = (date?: string | null) => date ? date.slice(5, 16).replace("T", " ") : "—";
const rows = (n: number) => n + (n === 1 ? " row" : " rows");

function issue(problem: JobDiagnostic & { error: string | null; durationMs?: number }) {
  const { detail, size, fault } = problem;
  const code = JobProblemSchema.safeParse(problem.error).data ?? "UNKNOWN_ERROR";
  if (size) return code + "  " + size.bytes + " B > " + size.limit + " B (64 KiB). Reduce fields or script output.";
  if (detail) return code + "  " + (detail.path ? detail.path + " → " : "") + detail.column +
    " expected " + detail.expected + ", received " + detail.actual + ".";
  if (fault) return code + "  " + fault.type + " at script line " + fault.line + ".";
  switch (code) {
    case "JOB_SIZE": return "JOB_SIZE  Report exceeds 64 KiB. Select fewer fields or reduce the report in a script.";
    case "JOB_FIELDS": return "JOB_FIELDS  Check the JSON paths and target column types.";
    case "JOB_OUTCOME_UNKNOWN": return code + (problem.durationMs ? " (" + problem.durationMs + " ms)" : "") +
      "  Check the provider before retrying.";
    case "JOB_ACCESS": case "JOB_AUTH": return code + "  Review the connection and the app’s permission to use it.";
    case "JOB_HTTP_406": return code + "  Check the Accept format on the connection. For an MCP source, choose MCP.";
    default: return code;
  }
}

export function terminal(columns = 80, env: NodeJS.ProcessEnv = process.env) {
  const width = Math.min(120, Math.max(36, columns || 80));
  const color = !!env.TERM && env.TERM !== "dumb" && env.NO_COLOR === undefined;
  const style = (text: string, code: number) => color ? "\x1b[" + code + "m" + text + "\x1b[0m" : text;
  const title = (subject: string, detail: string) => style("Milk", 36) + "  " + style(clean(subject), 1) + "  " + clean(detail);
  const next = (action: string) => "\n" + style("Next", 36) + "  " + clean(action);
  const join = (...lines: (string | false | undefined)[]) => lines.filter(Boolean).join("\n");
  const field = (label: string, value: string) => style(label.padEnd(9) + " ", 2) + clean(value);
  function table(labels: string[], rows: string[][]) {
    if (!rows.length) return "";
    const data = rows.map(row => row.map(clean));
    const sizes = labels.map((label, i) => data.reduce((n, row) => Math.max(n, cells(row[i])), label.length));
    let extra = sizes.reduce((n, size) => n + size, (sizes.length - 1) * 2) - width;
    while (extra-- > 0) {
      const i = sizes.indexOf(Math.max(...sizes));
      sizes[i]--;
    }
    const line = (row: string[]) => row.map((text, i) => {
      const value = clip(text, sizes[i]);
      const ink = /^(passed|active|started|restarted)$/.test(text) ? 32 :
        /^(failed|denied|empty|stale)$/.test(text) ? 31 :
        /^(paused|pending|unknown|skipped|unavailable)$/.test(text) ? 33 : 0;
      return (ink ? style(value, ink) : value) + " ".repeat(Math.max(0, sizes[i] - cells(value)));
    }).join("  ").trimEnd();
    return "\n" + [style(line(labels), 2), ...data.map(line)].join("\n");
  }

  function notices(report: { diagnostics?: Diagnostic[]; warnings?: string[]; skippedBinaryAssets?: string[] }) {
    const notes = [...report.diagnostics ?? []].sort((a, b) => a.severity.localeCompare(b.severity)).map(d =>
      d.severity + "  " + clean(d.file) + ":" + d.line + "  " + clean(d.code) + "\n  " + clean(d.message));
    for (const warning of report.warnings ?? []) notes.push("warning  " + clean(warning));
    if (report.skippedBinaryAssets?.length) notes.push(report.skippedBinaryAssets.length + " binary files omitted from checkout.");
    return join(...notes.slice(0, 4), notes.length > 4 && "+" + (notes.length - 4) + " more. Use --json for all diagnostics.");
  }

  function checks(report: Report<typeof check> | Extract<Report<typeof deploy>, { dryRun: boolean }>) {
    const dry = "dryRun" in report;
    const failed = !report.codeValid || "error" in report;
    const pending = report.access === "unknown";
    return join(title(report.slug, (dry ? "Dry run" : "Checks") + (failed ? " · blocked" : " · passed")),
      dry ? field("Files", report.source.length + " source · " + report.assets.length + " assets · nothing deployed") :
        field("Build", report.assetCount + " assets · " + Math.ceil(report.assetBytes / 1024) + " KiB" + (report.strict ? " · strict" : "")),
      dry ? report.artifact && field("Artifact", report.artifact) : field("Migration", report.migration.status),
      pending && field("Access", "Connection or sharing permissions still need review."),
      notices(report), next(failed ? "Fix the issues above, then run milk check" + (!dry && report.strict ? " --strict" : "") :
        "milk deploy --draft"));
  }

  function schedules(entries: Schedule[]) {
    const reasons: Record<ReleaseSchedule["reason"], string> = {
      started: "started", restarted: "restarted", unchanged: "unchanged", paused: "kept paused",
      requested_pause: "requested", confirm_post: "review POST", manual_update: "review update",
      unavailable: "check access", unscheduled: "no date", removed: "removed", already_published: "already published",
    };
    return table(["Job", "Schedule", "Next UTC", "Reason"], entries.map(job => [
      job.name, job.reason === "removed" ? "removed" : job.enabled ? "active" : "paused",
      instant(job.nextRun), job.reason ? reasons[job.reason] : "—",
    ]));
  }

  function release(report: Release, restored = false) {
    const { slug, version, revisionId, stableUrl, preview, needsCheckout } = report;
    const id = revision(revisionId);
    const entries = report.schedules ?? [];
    const post = entries.filter(job => job.reason === "confirm_post").map(job => job.name);
    const blocked = report.diagnostics?.some(issue => issue.severity === "error");
    return join(title(slug, preview ? "Draft saved" : (restored ? "Restored" : "Published") + " · v" + version),
      version > 0 && field("Live", link(stableUrl, slug)),
      preview && field("Preview", link(stableUrl, slug, revisionId)),
      id && field("Revision", id),
      report.testJobs && "Draft schedules are inactive. Review them with milk jobs.",
      notices(report), schedules(entries),
      report.jobsWarning && "Schedule activation was not confirmed by the server.",
      post.length > 0 && "Review external POST effects before enabling " + post.join(", ") + ".",
      next(needsCheckout ? "Keep local edits separate. Run milk checkout " + slug + " --into " + slug + "-live" :
        preview ? blocked || !id ? "milk check" : "Review the preview, then milk promote " + id + " if approved." :
        report.jobsWarning || post.length || entries.some(job => !job.enabled && job.reason !== "removed") ? "milk jobs " + slug :
        entries.some(job => job.enabled) ? "milk jobs " + slug + " --verify --if-version " + version : "milk status"));
  }

  function tests(items: Test[]) {
    const notes = items.flatMap(item => item.result?.ok === false ? [clean(item.name + "  " + issue(item.result))] : []);
    return join(table(["Job", "Test", "Time", "Result"], items.map(item => [
      item.name, item.status, item.durationMs === undefined ? "—" : item.durationMs + " ms",
      item.reason === "confirm_post" ? "review POST" : item.unavailable ?? (item.result?.ok ? rows(item.result.rows) : "—"),
    ])), ...notes);
  }

  function coverageLine(health?: JobHealth) {
    const sources = health?.sources.filter(source => source.expected);
    if (!sources?.length) return "";
    const pending = sources.filter(source => source.status !== "passed");
    return field("Sources", (sources.length - pending.length) + "/" + sources.length + " expected sources up to date" +
      (pending.length ? " · " + pending.map(source => source.name + " (" + source.status + ")").join(", ") : ""));
  }

  function scheduled(active: { name: string; enabled: boolean; nextRun: string | null }[], runs: JobRun[], version: number,
    draft: boolean, results: Test[] = [], health?: JobHealth) {
    const issues: string[] = [];
    const compact = width < 68;
    const records = active.map(job => {
      const test = results.find(item => item.name === job.name);
      const source = health?.sources.find(item => item.name === job.name);
      const recent = runs.find(r => r.name === job.name && r.version === version && r.trigger === "schedule");
      const run = draft ? undefined : source ? source.lastScheduled : recent;
      if (test?.result?.ok === false) issues.push(clean(job.name + " · test  " + issue(test.result)));
      if (run?.error && !run.running) {
        const detail = recent?.startedAt === run.startedAt && recent.error === run.error ? recent : run;
        issues.push(clean(job.name + " · schedule  " + issue(detail)));
      }
      const last = !run ? "—" : run.running ? "running" : run.error ? "failed" : rows(run.rows);
      return [job.name, draft ? "draft" : job.enabled ? "active" : "paused", test?.status ?? "—",
        ...(draft ? [] : [last, ...(!compact ? [instant(job.nextRun)] : [])])];
    });
    return join(table(["Job", "Schedule", "Test", ...(draft ? [] : ["Last run", ...(!compact ? ["Next UTC"] : [])])], records), ...issues);
  }

  function jobs(report: JobReport) {
    const { slug, version, revisionId, origin } = report;
    const draft = "draft" in report && !!report.draft;
    const heading = title(slug, (draft ? "Draft" : "Live · v" + version) + " · Jobs");
    const app = field(draft ? "Preview" : "Live", link(origin, slug, draft ? revisionId : undefined));
    const verify = "milk jobs " + slug + " --verify --if-version " + version;
    const id = draft && revision(revisionId);
    const studio = origin + "/studio/" + slug + (id ? "?revision=" + id : "");
    const settings = studio + "#taches";
    if ("verified" in report) {
      const { summary, verified, coverage } = report;
      const compact = width < 68;
      const notices = report.jobs.flatMap(job => job.lastScheduled?.error ? [
        clean(job.name + "  " + issue(job.lastScheduled)),
      ] : []);
      return join(heading, app, field("Checks", (verified ? "Verified" : summary.active ? "Incomplete" : "No active jobs") +
        " · " + summary.passed + "/" + summary.active + " passed · " + summary.paused + " paused" +
        (summary.unscheduled ? " · " + summary.unscheduled + " unscheduled" : "")),
        coverage && !!coverage.expected && field("Sources", coverage.passed + "/" + coverage.expected + " expected sources up to date"),
        coverage && !!coverage.missing.length && field("Missing jobs", coverage.missing.join(", ")),
        coverage && coverage.expected > coverage.passed && field("Review",
          [...report.jobs.filter(job => job.expected && job.status !== "passed").map(job => job.name), ...coverage.missing].join(", ")),
        table(["Job", "Status", "Rows", ...(!compact ? ["Table"] : []), "Total", ...(!compact ? ["Next UTC"] : [])],
          report.jobs.map(job => [job.name, job.lastScheduled?.running ? "running" : job.status,
            job.lastScheduled && !job.lastScheduled.running ? String(job.lastScheduled.rows) : "—",
            ...(!compact ? [job.table] : []), String(job.tableRows ?? job.countStatus), ...(!compact ? [instant(job.nextRun)] : [])])),
        ...notices, next(verified ? "Open " + link(origin, slug) : summary.active && summary.pending &&
          !coverage?.missing.length && !report.jobs.some(job => job.expected && !["pending", "passed"].includes(job.status)) &&
          summary.pending + summary.passed === summary.active
          ? "After the next run, " + verify : "Review " + settings));
    }
    if ("schedules" in report) {
      return join(heading, app, schedules(report.schedules), next(report.schedules.some(job => job.enabled) ? verify : "milk jobs " + slug));
    }
    if ("test" in report || "persisted" in report) {
      const items = "test" in report ? [report.test] : report.tests;
      const passed = items.filter(item => item.status === "passed").length;
      return join(heading, app, field("Tests", passed + "/" + items.length + " passed · no data saved"),
        tests(items), next(items.some(item => item.status === "unknown") ? "Check the provider before retrying." :
          passed === items.length ? draft ? "milk status" : verify : "Review " + settings));
    }
    const results = "tests" in report ? report.tests : undefined;
    const clocks = new Set(report.jobs.map(({ definition }) => definition.cron + " · " + (definition.timezone ?? "UTC")));
    return join(heading, app, !report.jobs.length && "No jobs declared in this revision.",
      clocks.size === 1 && field("Cron", [...clocks][0]),
      coverageLine(report.health),
      scheduled(report.jobs, report.recentRuns, version, draft, results, report.health),
      !!report.missing.length && field("Missing", report.missing.join(", ")),
      !results && "Job test results unavailable.",
      next(report.missing.length ? "Review " + studio + "#api" : !report.jobs.length ? "Declare services.jobs in milk.yaml and run milk check." :
        draft || !report.jobs.some(job => job.enabled) ? "Review " + settings : verify));
  }

  function remoteStatus(report: Extract<Report<typeof status>, { remote: true }>) {
    const { slug, role, version, stableUrl } = report;
    const label = !("draft" in report) ? "Choose a draft" : report.draft ?
      version ? "Draft · based on v" + version : "Draft only" : "Live · v" + version;
    const heading = title(slug, label + " · " + visibility(report) + " · " + role);
    const live = stableUrl && field("Live", stableUrl);
    if (!("drafts" in report)) return join(heading, live, next(report.next));
    const options = report.selectionRequired ? report.drafts : report.drafts.filter(item => item.revisionId !== report.revisionId);
    const drafts = join(...options.map(item => field("Draft", item.statusCommand) +
      "\n          " + instant(item.createdAt) + " UTC" + (item.changes.length ? " · " + clean(item.changes[0]) : "")));
    if (report.selectionRequired) return join(heading, drafts, next(report.next));
    const { review, summary, draft } = report;
    const { errors, warnings, blockedActions, blockedExchanges } = summary;
    const blocked = [...blockedActions, ...blockedExchanges];
    return join(heading, live,
      draft && field("Preview", report.url), field("Revision", report.revisionId),
      field("Review", report.reviewUrl),
      review.changes.length > 0 && field("Changes", review.changes.slice(0, 3).join(" · ") +
        (review.changes.length > 3 ? " · +" + (review.changes.length - 3) + " more" : "")),
      field("Checks", (draft ? (review.canPublish ? "passed" : "blocked") + " · " : "") +
        errors + (errors === 1 ? " error" : " errors") + " · " + warnings + (warnings === 1 ? " warning" : " warnings")),
      !!blocked.length && field("Access", "Review " + blocked.join(", ")),
      draft && field("Approval", review.canApprove ? "Owner decision required" : "Only the owner can publish"),
      notices(review),
      report.jobTests && table(["Job", "Advisory test", "Error"], report.jobTests.tests.map(item =>
        [item.name, item.status, item.error ?? "—"])),
      coverageLine(report.jobHealth),
      report.unavailable?.includes("jobTests") && "Advisory job tests unavailable.",
      report.unavailable?.includes("jobHealth") && "Scheduled deliveries unavailable. Check milk jobs " + slug + " --verify.",
      field("Checkout", report.checkoutCommand), drafts, next(report.next));
  }

  return {
    jobs, checks,
    deploy: (report: Report<typeof deploy>) => "dryRun" in report ? checks(report) : release(report),
    promote: (report: Release) => release(report),
    rollback: (report: Release) => release(report, true),
    share(report: Report<typeof share>) {
      const { slug, version, url, access, card, settings } = report;
      return join(title(slug, "Live · v" + version + " · " + access),
        field("Link", link(url, slug)),
        !!report.alias && field("Domain", report.alias),
        !!card && field("Fresh link", report.freshUrl),
        !!card && field("Title", card.title), !!card && field("Description", card.description),
        !!card && field("Image", card.image + " (" + card.artwork + ")"),
        !card && field("Settings", settings), next(report.next));
    },
    apps(report: Report<typeof listApps>) {
      const { apps, origin } = report;
      const first = apps.find(app => app.role !== "viewer");
      const wide = width >= 72;
      return join(title("Apps", apps.length + " available · " + origin),
        table(["App", ...(wide ? ["Name"] : []), "Version", "Access", "Role"], apps.map(app =>
          [app.slug, ...(wide ? [app.name] : []), app.version ? "v" + app.version : "draft", visibility(app), app.role])),
        next(first ? "milk checkout " + first.slug : apps.length ? "Open " + link(origin, apps[0].slug, apps[0].version ? undefined : apps[0].revisionId)
          : "milk init mon-app"));
    },
    status(report: Report<typeof status>) {
      if ("remote" in report) return remoteStatus(report);
      const { slug, origin } = report;
      if (!("version" in report) || !origin) {
        return join(title(slug, "No release found"), next(origin ? "milk deploy --dry-run" : "milk dev"));
      }
      const { version, revisionId, role, checkout, upToDate, jobs: entries } = report;
      const preview = checkout?.previewId ?? (version ? undefined : revisionId);
      const id = preview && revision(preview);
      const other = report.revisions.find(item => item.state === "preview" && item.revisionId !== preview);
      const history = report.revisions.filter(item => item.state === "previous");
      const review = report.review?.revisionId === (preview ?? revisionId) && report.review.version === version ? report.review : undefined;
      const diagnostics = review?.diagnostics ?? report.checks?.find(c => c.revisionId === (preview ?? revisionId))?.diagnostics;
      const failures = report.problems?.filter(problem => problem.revisionId === (preview ?? revisionId));
      const draft = !!preview && preview !== (version ? revisionId : undefined);
      const ready = review?.state === "draft" && review.canPublish && review.canApprove && id;
      const blocked = diagnostics?.some(d => d.severity === "error");
      const action = role === "viewer" ? "Open the app link above." :
        !upToDate ? "milk checkout " + slug + " --into " + slug + "-live" :
        blocked ? "milk check" : !review || report.unavailable?.length || failures?.length || draft && !ready ?
          "Review " + origin + "/studio/" + slug :
        ready ? "Review the preview, then milk promote " + id + " if approved." : "milk deploy --draft";
      return join(title(slug, (version ? "Live · v" + version : "Draft only") + " · " + visibility(report) + " · " + role),
        !!version && field("Live", link(origin, slug)),
        !!version && !!revision(revisionId) && field("Revision", revisionId),
        preview && field("Preview", link(origin, slug, preview)),
        other && field("Draft", link(origin, slug, other.revisionId)),
        !!history.length && !!revision(history[0].revisionId) && field("History", history[0].revisionId +
          (history.length > 1 ? " · " + (history.length - 1) + " more with --json" : "")),
        field("Checkout", !checkout ? "not linked" : upToDate ? "up to date" : "outdated · keep local edits separate"),
        review && field("Review", review.state + (review.state === "draft" ? review.canPublish ? " · checks passed" : " · blocked" : "")),
        !!failures?.length && field("Problems", failures.length + " browser issues on this revision"),
        report.storageSetup && "Production storage disabled. Review app settings.",
        !!report.unavailable?.length && field("Missing", report.unavailable.join(", ")),
        notices({ diagnostics }),
        !draft && coverageLine(report.jobHealth),
        entries && !draft && scheduled(entries, report.recentRuns ?? [], version, false, report.jobTests?.tests, report.jobHealth),
        draft && report.jobTests && tests(report.jobTests.tests), next(action));
    },
    blocks(report: Report<typeof listBlocks>) {
      const { connected, blocks } = report;
      const focused = blocks.length + connected.length <= 3;
      const first = blocks.find(block => block.kind === "element") ?? blocks[0];
      return join(title("Blocks", report.registryRevision),
        table(["Name", "Use", "Component"], [
          ...connected.map(block => [block.name, "HTML", block.title]),
          ...blocks.map(block => [block.name, "JS", block.title]),
        ]),
        ...(focused ? [...connected.map(item => item.example), ...blocks.flatMap(item => [item.import, item.example])].map(clean) : []),
        next(focused ? first ? "milk add " + first.name : "Load /sdk.js in the page and adapt the example above." : "milk blocks dashboard"));
    },
    error: (code: string, message: string) => style(clean(code), 31) + "  " + clean(message),
  };
}
