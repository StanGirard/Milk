import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { routes, SlugSchema, type ActionSignature, type DeployInput, type DeployResult, type SchedulePolicy } from "../../core/src/index.js";
import { appUrl, defaultOrigin, originOf, request, reviewUrl } from "./api.js";
import { apiSource } from "../../core/src/api-snapshot.js";
import { blockers } from "../../core/src/analyze.js";
import { migrationPlan } from "../../core/src/migration.js";
import { CliError, fail } from "./errors.js";
import { incompatible } from "./explain.js";
import { directory, inspect, jsonFile, localRoot, optional, protectState, save } from "./files.js";
import { manifestFrom, snapshot, validateSource } from "./project.js";

const stateFile = ".milk/link.json";
const pin = z.strictObject({
  version: z.int().nonnegative(), revisionId: z.string().min(1),
  previewId: z.string().optional(), needsCheckout: z.boolean().optional(),
});
const linkSchema = z.strictObject({
  origin: z.string().transform(originOf), slug: SlugSchema, base: pin.optional(),
});
type Link = z.infer<typeof linkSchema>;

function writeLink(link: Link, root = ".") {
  save(join(root, stateFile), JSON.stringify(link) + "\n", true);
}

function project(slug: string): Link {
  if (!optional(stateFile)) return { origin: defaultOrigin(), slug };
  const link = linkSchema.parse(jsonFile(stateFile));
  if (link.slug !== slug || (process.env.MILK_ORIGIN && defaultOrigin() !== link.origin)) {
    fail("LINK_MISMATCH", link.slug !== slug
      ? "This directory is linked to " + link.slug + ", but milk.yaml names " + slug + ". Restore app: " + link.slug + ". For a separate app, copy the project without .milk/ to a new directory."
      : "This directory is linked to " + link.origin + ", but MILK_ORIGIN names another server. Unset it, or use a separate directory.");
  }
  return link;
}

export function link(value: string) {
  const origin = originOf(value);
  const slug = manifestFrom().app;
  if (optional(stateFile)) {
    const previous = project(slug);
    if (previous.origin !== origin) fail("LINK_MISMATCH", "Already linked to " + previous.origin + ". To publish elsewhere, copy the project without .milk/ to a new directory.");
  } else {
    writeLink({ origin, slug });
  }
  return { origin, slug };
}

// Local edits are never rebased. Give the exact way back to the live version.
const refresh = (link: Link) => "From the parent directory, run milk checkout " + link.origin + "/apps/" + link.slug +
  " --into " + link.slug + "-live, reapply your edits there and propose them again.";

async function explained<T>(link: Link, result: Promise<T>, next?: DeployInput) {
  try {
    return await result;
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    if (/CONFLICT$/.test(error.code)) fail(error.code, "The live version changed since this checkout. " + refresh(link));
    if (error.code === "INCOMPATIBLE_SCHEMA" && next) {
      const live = await request(link.origin, "checkout", {}, link.slug).catch(() => undefined);
      if (live) fail(error.code, incompatible(live, next));
    }
    throw error;
  }
}

// Respect the current directory's pin even if another login was more recent.
export function currentOrigin() {
  return optional(stateFile) ? project(manifestFrom().app).origin : defaultOrigin();
}

export async function whoami() {
  const origin = currentOrigin();
  return { origin, ...await request(origin, "context", {}) };
}

export async function actionTypes() {
  const manifest = manifestFrom();
  const names = manifest.services?.api ?? [];
  if (!names.length) return [];
  const { slug, origin } = project(manifest.app);
  const { actions } = await request(origin, "appConfig", {}, slug);
  const missing = names.filter(name => !actions.some(action => action.name === name));
  if (missing.length) fail("API_NOT_CONNECTED", "Configure these actions in Milk first: " + missing.join(", "));
  return actions.filter(action => names.includes(action.name));
}

export async function exchanges() {
  const { slug, origin } = project(manifestFrom().app);
  const { project: target, offers, exports } = await request(origin, "exchanges", {}, slug);
  return { origin, project: target, offers, exports,
    next: "Copy a definition under services.imports with a local alias. Use a $apps sample in milk/fixtures.json. Only owners can grant access in Studio → Échanges." };
}

export async function integrations() {
  const origin = currentOrigin();
  const { actions, providers } = await request(origin, "integrations", {});
  return { origin, actions, providers, next: "Declare actions in services.api and save a draft. Use milk jobs <slug> --json for hourly refresh. Manage keys in " + origin + "/variables and per-app grants in " + origin + "/connections#api." };
}

export async function jobs(value?: string, mode: "inspect" | "manage" = "inspect") {
  const target = !value ? project(manifestFrom().app) :
    mode === "manage" ? appTarget(value) : await inspectionAddress(value);
  const { origin, slug } = target;
  if (!SlugSchema.safeParse(slug).success) fail("INVALID_URL", "Expected an app slug or preview URL.");
  const requested = "previewId" in target ? target.previewId : "base" in target ? target.base?.previewId : undefined;
  const [tasks, config, app] = await Promise.all([
    request(origin, "jobs", {}, slug), request(origin, "appConfig", {}, slug), request(origin, "detail", {}, slug),
  ]);
  const revisionId = requested ?? app.revisionId;
  const [review, report] = await Promise.all([
    requested ? request(origin, "review", {}, { slug, revisionId }) : undefined,
    request(origin, "jobTests", {}, { slug, revisionId }).catch(() => undefined),
  ]);
  if (app.slug !== slug || (tasks.health && (tasks.health.version !== app.version || tasks.health.revisionId !== app.revisionId)) ||
      (review && (review.revisionId !== revisionId || review.version !== app.version ||
      (review.state !== "draft" && review.state !== "live"))) ||
      (report && (report.revisionId !== revisionId || report.version !== app.version))) {
    fail("VERSION_CONFLICT", "The selected revision changed. Run milk status before checking the jobs again.");
  }
  const draft = review?.state === "draft" || app.version === 0;
  const jobs = draft && review ? review.jobs.flatMap(({ name, after }) =>
    after ? [{ name, enabled: false, nextRun: null, definition: after }] : []) : tasks.jobs;
  const studio = origin + "/studio/" + slug + (draft ? "?revision=" + encodeURIComponent(revisionId) : "");
  const actions = config.actions.filter(action => action.execution || action.response === "balance")
    .map(({ name, method, fields, dynamic, execution, response, enabled, authorized }) => ({
      name, method, fields, dynamic, execution, type: response === "balance" ? "stripe_balance" : "api_snapshot", enabled, authorized,
    }));
  const declared = jobs.flatMap(({ definition: { action } }) => {
    const name = action.type === "stripe_balance" ? action.api : apiSource(action)?.api;
    return name ? [name] : [];
  });
  const missing = [...new Set(declared.filter(name => !actions.some(action => action.name === name && action.enabled && action.authorized)))];
  return { origin, slug, version: app.version, revisionId, draft, jobs, recentRuns: tasks.runs, actions, missing,
    ...(!draft && tasks.health && { health: tasks.health }),
    ...(report ? { tests: report.tests } : { unavailable: ["tests"] }), advisory: true,
    studio: studio + "#taches", connections: studio + "#api", secrets: origin + "/variables",
    next: "Use api_snapshot or script in services.jobs. The owner can test a draft with --test <name> or in Studio → Tâches. " +
      "Tests are advisory. Review POST effects before sending, never repeat an unknown outcome automatically. " +
      "Inspect production with milk jobs " + slug + " --verify --json. Use --enable <names...> to resume a paused schedule." };
}

export async function listApps() {
  const origin = currentOrigin();
  const { apps } = await request(origin, "apps", {});
  return { origin, apps: apps.map(app => ({ ...app, url: !app.version && (app.draftCount ?? 0) > 1 ?
    origin + "/studio/" + app.slug : origin + "/apps/" + app.slug + (app.version ? "" : "/preview/" + app.revisionId) })) };
}

type AppTarget = { origin: string; slug: string; previewId?: string; alias?: string };

function appTarget(value: string): AppTarget {
  const target = SlugSchema.safeParse(value).success ? { origin: currentOrigin(), slug: value } : appUrl(value);
  const { origin, slug } = target;
  if (!SlugSchema.safeParse(slug).success) fail("INVALID_URL", "The address does not end with a valid app slug.");
  return { origin, slug, previewId: "previewId" in target ? target.previewId : undefined };
}

// Resolve a shared host only through the user's configured Milk installation.
// Checkout, dispatch and configuration changes still require a canonical target.
export async function inspectionAddress(value: string): Promise<AppTarget> {
  const alias = /^https:\/\/([a-z0-9.-]{1,247})\/?$/i.exec(value);
  if (alias) {
    const origin = currentOrigin();
    const host = alias[1].toLowerCase();
    const { slug } = await request(origin, "resolveAppLink", { host });
    return { origin, slug, alias: "https://" + host };
  }
  // ?v= refreshes link previews. It never pins an old release or a draft.
  const shared = /^(https?:\/\/[^?#\s]+\/apps\/[a-z0-9-]+\/?)(?:\?(?:v=[1-9]\d{0,14}|visiteur))?#?$/.exec(value);
  return appTarget(shared?.[1] ?? value);
}

const revisionPattern = /^[\w-]{1,128}$/;

function commandUrl(url: string) {
  // Only print copyable commands made of known-safe URL and ID characters.
  // Quote IPv6 addresses so the brackets cannot expand as a shell glob.
  if (!/^[\w.:\[\]/-]+$/.test(url)) fail("INVALID_ORIGIN", "Use a Milk server hostname or IP address.");
  return url.includes("[") ? "'" + url + "'" : url;
}

function checkoutCommand(url: string, revisionId?: string) {
  return "milk checkout " + commandUrl(url) + (revisionId ? " --if-revision " + revisionId : "");
}

async function remoteStatus(value: string) {
  const studio = reviewUrl(value);
  const { origin, slug, previewId, alias }: AppTarget = studio ?? await inspectionAddress(value);
  if (!SlugSchema.safeParse(slug).success) fail("INVALID_URL", "Expected an app slug.");
  const requested = previewId ?? studio?.revisionId;
  const app = await request(origin, "detail", {}, slug);
  const { role, version } = app;
  if (app.slug !== slug || !revisionPattern.test(app.revisionId)) fail("BAD_RESPONSE", "Unexpected app or revision.");
  if (alias && !version) fail("NOT_FOUND", "This host no longer points to a live app.");
  const stable = origin + "/apps/" + slug;
  const info = {
    remote: true as const, origin, slug, version, published: version > 0, ...(alias && { alias }),
    public: app.public, passwordProtected: app.passwordProtected,
    liveRevisionId: version ? app.revisionId : null, stableUrl: version ? stable : undefined,
  };
  if (role === "viewer") {
    if (requested || !version) fail("FORBIDDEN", "Ask the owner for editor access to inspect a revision.");
    return { ...info, role, url: stable, revisionId: app.revisionId, draft: false,
      next: "Open the live app. Ask the owner for editor access to make changes." };
  }

  const drafts = app.revisions.filter(r => r.preview && r.baseVersion === version).map(({ id, changes, createdAt }) => {
    if (!revisionPattern.test(id) || (version && id === app.revisionId)) fail("BAD_RESPONSE", "Unexpected draft revision.");
    const url = stable + "/preview/" + id;
    return { revisionId: id, createdAt, changes, url,
      statusCommand: "milk status " + commandUrl(url) + " --json", checkoutCommand: checkoutCommand(url, id) };
  });
  // At v0 the server pointer is the newest draft, not an instruction to edit it.
  if (!version && !drafts.some(item => item.revisionId === app.revisionId)) {
    fail("BAD_RESPONSE", "The current draft is missing from the app's revisions.");
  }
  if (!requested && !version && drafts.length > 1) {
    return { ...info, role, drafts, selectionRequired: true as const,
      next: "Confirm which draft to resume, then run milk status with its preview URL." };
  }
  const revisionId = requested ?? app.revisionId;
  const draft = !!previewId || !version || revisionId !== app.revisionId;
  const selected = drafts.find(item => item.revisionId === revisionId);
  if (draft && !selected) {
    fail("NOT_FOUND", "This is not a current draft. Run milk status " + slug + " --json and confirm the intended revision.");
  }
  const review = await request(origin, "review", {}, { slug, revisionId });
  if (review.revisionId !== revisionId || review.version !== version || review.state !== (draft ? "draft" : "live") ||
      (draft && review.baseVersion !== version) || (review.canApprove !== (role === "owner")) ||
      (!requested && !version && review.otherDrafts > 0)) {
    fail("VERSION_CONFLICT", "The revision, choices or access changed. Run milk status " + slug + " --json and review again.");
  }
  if (review.studioUrl !== origin + "/studio/" + slug + "?revision=" + revisionId) {
    fail("BAD_RESPONSE", "The review link does not match the requested app and revision.");
  }
  const jobs = review.jobs.filter(item => item.after).map(item => item.name);
  function optionalJobs(error: unknown) {
    if (!(error instanceof CliError) || ["FORBIDDEN", "UNAUTHORIZED", "VERSION_CONFLICT"].includes(error.code)) throw error;
    return undefined;
  }
  const [testReport, jobHealth] = await Promise.all([
    jobs.length ? request(origin, "jobTests", {}, { slug, revisionId }).catch(optionalJobs) : undefined,
    jobs.length && !draft ? request(origin, "jobs", {}, slug).then(data => data.health).catch(optionalJobs) : undefined,
  ]);
  if (jobHealth && (jobHealth.version !== version || jobHealth.revisionId !== revisionId ||
      jobHealth.sources.length !== jobs.length || jobs.some(name => !jobHealth.sources.some(source => source.name === name)))) {
    fail("VERSION_CONFLICT", "The scheduled sources changed. Review the live app again.");
  }
  if (testReport && (testReport.revisionId !== revisionId || testReport.version !== version || testReport.tests.length !== jobs.length ||
      jobs.some(name => !testReport.tests.some(item => item.name === name)))) {
    fail("VERSION_CONFLICT", "The revision changed while reading advisory tests. Review the app again.");
  }
  // Return the review decision without scripts, request bodies, member details
  // or runtime error text. Tests and observations are not publication gates.
  const { state, baseVersion, codeValid, canApprove, canPublish, otherDrafts, studioUrl, changes, diagnostics, preview } = review;
  const summary = {
    errors: diagnostics.filter(item => item.severity === "error").length,
    warnings: diagnostics.filter(item => item.severity === "warning").length,
    blockedActions: review.actions.filter(item => !["ready", "simulated"].includes(item.status)).map(item => item.name),
    blockedExchanges: (review.exchanges ?? []).filter(item => !["ready", "simulated"].includes(item.status)).map(item => item.name),
  };
  return {
    ...info, role, drafts, selectionRequired: false as const, revisionId, draft, url: selected?.url ?? stable,
    checkoutCommand: selected?.checkoutCommand ?? checkoutCommand(stable, revisionId), reviewUrl: studioUrl,
    summary, review: { revisionId, version, baseVersion, state, codeValid, canApprove, canPublish, otherDrafts,
      studioUrl, changes, diagnostics, preview },
    jobTests: testReport && { revisionId, version, advisory: true, tests: testReport.tests.map(({ name, status, at, result }) =>
      ({ name, status, at, ...(result?.ok === false && { error: result.error }) })) },
    jobHealth,
    unavailable: jobs.length && (!testReport || (!draft && !jobHealth))
      ? [...(!testReport ? ["jobTests"] : []), ...(!draft && !jobHealth ? ["jobHealth"] : [])] : undefined,
    next: !draft ? drafts.length
      ? "This checkout starts from the live version. To resume a draft, run milk status with its preview URL."
      : "Use the pinned checkout command, then save edits with milk deploy --draft --json."
      : !canPublish ? "Resolve the blocking checks or permissions, then review this draft again."
      : canApprove ? "Test this preview and review the changes before deciding whether to publish."
      : "Test this preview and send its review link to the owner for approval.",
  };
}

export async function status(value?: string) {
  if (value !== undefined) return remoteStatus(value);
  const { app: slug } = manifestFrom();
  const local = optional(stateFile) ? project(slug) : undefined;
  let origin: string;
  try {
    origin = local?.origin ?? defaultOrigin();
  } catch (error) {
    if (!(error instanceof CliError && error.code === "NO_ORIGIN")) throw error;
    return { slug, published: false, next: "Run milk dev to work locally. " + error.message };
  }
  const app = await request(origin, "detail", {}, slug).catch((error: unknown) => {
    if (error instanceof CliError && error.code === "NOT_FOUND" && !local?.base) return;
    throw error;
  });
  if (!app) return { slug, origin, published: false, next: "Check milk deploy --dry-run --json, then publish with milk deploy --json." };
  const url = origin + "/apps/" + slug + (app.version ? "" : "/preview/" + app.revisionId);
  const { version, revisionId, role } = app;
  // A partial response from an older deployment is still useful. Explicitly
  // flag the missing checks so agents cannot confuse them with a clean bill.
  const base = local?.base;
  const target = base?.previewId ?? revisionId;
  const unavailable: string[] = [];
  function optionalReport<T>(name: string, operation: Promise<T>) {
    return operation.catch(() => { unavailable.push(name); return undefined; });
  }
  const [problems, checks, services, tasks, config, review, jobTests] = role === "viewer" ? [] : await Promise.all([
    optionalReport("problems", request(origin, "problems", {}, slug).then(result => result.problems)),
    optionalReport("checks", request(origin, "checks", {}, slug).then(result => result.checks)),
    optionalReport("services", request(origin, "services", {}, slug)),
    optionalReport("jobs", request(origin, "jobs", {}, slug)),
    optionalReport("config", request(origin, "appConfig", {}, slug)),
    optionalReport("review", request(origin, "review", {}, { slug, revisionId: target })),
    optionalReport("jobTests", request(origin, "jobTests", {}, { slug, revisionId: target })),
  ]);
  const upToDate = !!base && base.version === version && !base.needsCheckout &&
    (base.revisionId === revisionId || (!version && app.revisions.some(r => r.preview && r.id === base.previewId)));
  if (tasks?.health && (tasks.health.revisionId !== revisionId || tasks.health.version !== version)) {
    fail("VERSION_CONFLICT", "The live version changed while reading scheduled sources. Run milk status again.");
  }
  const revisions = app.revisions.map(({ id, createdAt, authorName, preview, baseVersion, changes }) => ({
    revisionId: id, createdAt, authorName, changes,
    // A preview can only be promoted onto the version it was built from.
    state: version === 0 ? "draft" : id === revisionId ? "live" : !preview ? "previous" : baseVersion === version ? "preview" : "outdated",
  }));
  return {
    slug, origin, published: version > 0, public: app.public, passwordProtected: app.passwordProtected, url, studio: origin + "/studio/" + slug, role, version, revisionId,
    checkout: base && { version: base.version, revisionId: base.revisionId, previewId: base.previewId },
    ...(review?.storage === "disabled" && { storageSetup: {
      message: "Production storage is disabled. The owner can activate Milk storage or connect a private S3 bucket.",
      url: review.studioUrl + "#services", organization: origin + "/connections#s3",
    } }),
    upToDate, revisions, problems, checks, services, config, review, ...(unavailable.length && { unavailable: unavailable.sort() }), jobs: tasks?.jobs, recentRuns: tasks?.runs.slice(0, 12),
    ...(!base?.previewId && tasks?.health && { jobHealth: tasks.health }),
    ...(jobTests && jobTests.revisionId === target && jobTests.version === version && { jobTests }),
    ...(tasks && { jobsUrl: origin + "/studio/" + slug + (base?.previewId ? "?revision=" + encodeURIComponent(target) : "") + "#taches" }),
    next: !base ? "This directory is not a checkout of the published app. " + refresh({ origin, slug })
      : !upToDate ? "The live version changed since this checkout. " + refresh({ origin, slug })
      : role === "viewer" ? "Your account can use this app but not change it."
      : !review ? "Review unavailable. Inspect the selected revision in Studio before publishing."
      : review.state === "draft" && !review.canPublish ? "Resolve the blocked checks and actions in " + review.studioUrl
      : review.state === "draft" && review.canApprove ? "Test the preview and review changes. When approved, run milk promote " + target + "."
      : "Save with milk deploy --draft --json. The owner uses milk promote <revisionId> or publishes local changes with milk deploy --publish.",
  };
}

export async function access(mode?: string) {
  if (mode !== undefined && mode !== "private" && mode !== "organization") {
    fail("INVALID_AUDIENCE", "Choose private or organization.");
  }
  const { origin, slug, base } = project(manifestFrom().app);
  if (!base) fail("CHECKOUT_REQUIRED", "This directory is not linked to a published app. Publish it with milk deploy, or run this command in a checkout.");
  const audience = mode === undefined
    ? await request(origin, "audience", {}, slug)
    : await request(origin, "setAudience", { organization: mode === "organization" }, slug);
  return { origin, slug, ...audience, ...(audience.public && {
    warning: audience.passwordProtected
      ? "Anyone with the link password can read the shared fields. Manage this link separately in app settings."
      : "This app is publicly readable without signing in. Manage public access separately in Studio.",
    accessUrl: origin + "/studio/" + slug + "#acces",
  }) };
}

export const templates = routes.starter.input.shape.template.options;

export async function create(template: string, slug: string, draft = false,
  names: { balanceAction?: string; slackAction?: string } = {}) {
  if (template === "tresorerie") draft = true;
  else if (names.balanceAction !== undefined || names.slackAction !== undefined) {
    fail("INVALID_STARTER", "The action options are for the tresorerie template.");
  }
  const parsed = routes.starter.input.safeParse({ template, slug, ...names, ...(draft && { mode: "draft" }) });
  if (!parsed.success) fail("INVALID_STARTER", `Expected milk create <template> <slug> with one of ${templates.join(", ")}, then a slug such as mon-app.`);
  const origin = currentOrigin();
  const result = await request(origin, "starter", parsed.data);
  const stable = origin + "/apps/" + slug;
  if (result.slug !== slug || result.preview !== draft || result.version !== (draft ? 0 : 1) ||
      result.url !== stable + (draft ? "/preview/" + encodeURIComponent(result.revisionId) : "")) {
    fail("BAD_RESPONSE", "Unexpected deployment result. Check milk apps --json before retrying.");
  }
  // A new proposal may appear before the command is used. Retain the
  // validated preview URL so the original files remain the checkout target.
  return { ...result, checkout: "milk checkout " + result.url };
}

export async function checkout(value: string, into?: string, ifRevision?: string) {
  const { origin, slug, previewId } = appTarget(value);
  if (ifRevision !== undefined && !revisionPattern.test(ifRevision)) fail("USAGE", "Use --if-revision with a revision ID from milk status.");
  const changed = () => fail("VERSION_CONFLICT", "The requested revision differs from the checkout. Run milk status " + slug + " --json and review again.");
  if (ifRevision && previewId && ifRevision !== previewId) changed();
  const target = localRoot(into ?? slug);
  if (!target || (directory(dirname(target)) && inspect(target))) {
    const url = origin + "/apps/" + slug + (previewId ? "/preview/" + previewId : "");
    const suffix = previewId ? "-draft" : "-live";
    fail("EXISTS", (into ?? "./" + slug) + " already exists. Name a new directory: " +
      checkoutCommand(url, ifRevision) + " --into " + slug + suffix);
  }
  const result = previewId ? await request(origin, "checkoutDraft", {}, { slug, revisionId: previewId })
    : await request(origin, "checkout", {}, slug);
  const { manifest, source, revisionId, version } = result;
  if (manifest.app !== slug || (previewId && revisionId !== previewId)) fail("BAD_RESPONSE", "Unexpected checkout slug or revision.");
  if (ifRevision && revisionId !== ifRevision) changed();
  const baseId = "baseRevisionId" in result && typeof result.baseRevisionId === "string" ? result.baseRevisionId : revisionId;
  const draft = !!previewId || version === 0;
  validateSource(manifest, source);
  directory(dirname(target), true);
  mkdirSync(target, { mode: 0o700 });
  try {
    for (const [path, data] of Object.entries(source)) {
      save(join(target, path), Buffer.from(data, "base64"));
    }
    protectState(target);
    writeLink({ origin, slug, base: { revisionId: baseId, version, ...(draft && { previewId: revisionId }) } }, target);
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
  return { slug, version, revisionId, url: origin + "/apps/" + slug + (draft ? "/preview/" + revisionId : ""),
    directory: into ?? slug, ...(draft && { preview: true }) };
}

function record(link: Link, result: DeployResult, preview: boolean, needsCheckout = false) {
  const stableUrl = link.origin + "/apps/" + link.slug;
  const { version, revisionId } = result;
  const url = stableUrl + (preview ? "/preview/" + encodeURIComponent(revisionId) : "");
  if (result.slug !== link.slug || result.preview !== preview || result.url !== url ||
      version !== (link.base?.version ?? 0) + (preview ? 0 : 1)) {
    fail("BAD_RESPONSE", "Unexpected deployment result. Check milk apps --json before retrying.");
  }
  const base = preview ? { ...(version ? link.base! : { version, revisionId }), previewId: revisionId }
    : { version, revisionId, needsCheckout };
  writeLink({ ...link, base });
  const jobsUrl = link.origin + "/studio/" + link.slug + "#taches";
  const paused = result.schedules?.filter(job => !job.enabled && job.reason !== "removed");
  const needsPost = paused?.filter(job => job.reason === "confirm_post").map(job => job.name);
  return { ...result, stableUrl, needsCheckout,
    ...(result.schedules?.length && {
      jobsUrl, verifyJobs: "milk jobs " + link.slug + " --verify --if-version " + version + " --json",
      ...(needsPost?.length && { confirmPost: "Review POST effects first. To start these schedules run milk jobs " +
        link.slug + " --enable " + needsPost.join(" ") + " --if-version " + version + " --confirm-post" }),
    }),
    ...(!preview && !result.schedules && result.changes.some(change => /[+~] job /.test(change)) && {
      jobsUrl, jobsWarning: "The server did not confirm schedules. Check milk jobs " + link.slug + " --json.",
    }),
  };
}

// Keep the project but forget a deleted app, so its next deploy creates a new one.
export function unlink(origin: string, slug: string) {
  if (!optional(stateFile)) return false;
  const link = linkSchema.parse(jsonFile(stateFile));
  if (link.origin !== origin || link.slug !== slug) return false;
  writeLink({ origin, slug });
  return true;
}

function needsAccess(manifest: ReturnType<typeof manifestFrom>) {
  return !!manifest.services?.api?.length || Object.keys(manifest.services?.imports ?? {}).length > 0;
}

// CI and agents can evaluate an entire build locally without linking an app,
// writing an artifact, opening a browser, or sending credentials.
export async function check(options: { strict?: boolean; source?: string[] }, contracts?: readonly ActionSignature[]) {
  const { payload, schema, diagnostics, warnings, skippedBinaryAssets } = snapshot(options.source, contracts);
  const slug = payload.manifest.app;
  const migration = contracts ? await request(project(slug).origin, "schemaPlan", { schema: schema ?? null }, slug).catch((error: unknown) => {
    if (error instanceof CliError && error.code === "NOT_FOUND" && !project(slug).base) {
      return migrationPlan({ version: 0, schema: null }, schema);
    }
    throw error;
  }) : { status: "unchecked" as const };
  if (migration.status === "incompatible") diagnostics.push({
    severity: "error", code: "INCOMPATIBLE_SCHEMA", file: payload.manifest.services!.database!.schema,
    line: 1, message: migration.conflicts.slice(0, 5).join(", ") + ". Keep published columns and add new ones.",
  });
  const errors = blockers(diagnostics);
  const strict = !!options.strict;
  const assets = Object.values(payload.assets);
  const report = {
    slug, migration, codeValid: !errors, canPublish: !errors && !needsAccess(payload.manifest),
    access: needsAccess(payload.manifest) ? "unknown" : "not_required", preview: "not_run", strict,
    assetCount: assets.length, assetBytes: assets.reduce((n, file) => n + Buffer.byteLength(file, "base64"), 0),
    diagnostics, warnings, ...(skippedBinaryAssets.length && { skippedBinaryAssets }),
  };
  if (errors || (strict && (diagnostics.length || warnings.length || skippedBinaryAssets.length))) {
    return { ...report, error: {
      code: "CHECKS_FAILED", message: errors || "Review warnings and skipped files before releasing in strict mode.",
    } };
  }
  return report;
}

type ActivationOptions = { jobs?: string; confirmPost?: boolean };
function schedulePolicy(options: ActivationOptions, draft: boolean): SchedulePolicy | undefined {
  if (draft) {
    if (options.jobs || options.confirmPost) fail("USAGE", "A draft never runs scheduled jobs. Choose the policy at publication.");
    return;
  }
  if (options.jobs !== undefined && !["auto", "paused"].includes(options.jobs)) {
    fail("USAGE", "Use --jobs auto or --jobs paused when publishing.");
  }
  if (options.jobs === "paused" && options.confirmPost) fail("USAGE", "Choose either --jobs paused or --confirm-post.");
  return options.confirmPost ? "confirm-post" : options.jobs === "paused" ? "paused" : "auto";
}

type DeployOptions = ActivationOptions & { preview?: boolean; draft?: boolean; publish?: boolean; dryRun?: boolean; artifact?: boolean; source?: string[] };
export async function deploy(options: DeployOptions) {
  if (options.artifact && !options.dryRun) fail("USAGE", "Use --artifact with --dry-run.");
  if ([options.draft, options.preview, options.publish].filter(Boolean).length > 1) {
    fail("USAGE", "Choose one of --draft, --publish or --preview.");
  }
  const preview = !!(options.draft || options.preview);
  const schedules = schedulePolicy(options, preview);
  const { payload, skippedBinaryAssets, excluded, notIncluded, warnings, diagnostics } = snapshot(options.source);
  const notice = {
    ...(skippedBinaryAssets.length && { skippedBinaryAssets }),
    warnings: [...(skippedBinaryAssets.length ? ["Unsupported binary or oversized media omitted from editable source and checkout. Use UTF-8 representations for rebuilds or supply assets through dist/ or the configured frontend."] : []), ...warnings],
    excluded, diagnostics,
  };
  const slug = payload.manifest.app;
  if (options.dryRun) {
    const artifact = options.artifact ? ".milk/artifact.json" : undefined;
    if (artifact) save(artifact, JSON.stringify(payload));
    const codeValid = !blockers(diagnostics);
    return { dryRun: true, slug, codeValid, canPublish: codeValid && !needsAccess(payload.manifest),
      access: needsAccess(payload.manifest) ? "unknown" : "not_required", preview: "not_run", artifact, ...notice, notIncluded, source: Object.keys(payload.source), assets: Object.keys(payload.assets) };
  }
  const link = project(slug);
  if (link.base && !preview && !options.publish) fail("PREVIEW_REQUIRED", slug +
    " is linked. Use milk deploy --draft (or --preview) for review, or milk deploy --publish as owner.");
  if ((options.preview && !link.base) || link.base?.needsCheckout) {
    fail("CHECKOUT_REQUIRED", link.base ? "Another version went live since this checkout. " + refresh(link)
      : "Nothing is published from this directory yet. Use milk deploy --json for a new app. For an existing one: " + refresh(link));
  }
  const failed = blockers(diagnostics);
  if (!preview && failed) fail("CHECKS_FAILED", failed + "\nFix these errors or use milk deploy --draft.");
  const mode = options.draft || (options.preview && !link.base?.version) ? "draft" : options.publish ? "publish" : undefined;
  const result = await explained(link, request(link.origin, "deploy", {
    ...payload, ...(link.base && { version: link.base.version, expectedRevisionId: link.base.previewId ?? link.base.revisionId }), ...(mode ? { mode } : preview && { preview: true }),
  }, "", undefined, { schedules }), payload);
  return { ...notice, ...record(link, result, preview),
    ...(preview && Object.keys(payload.manifest.services?.jobs ?? {}).length && {
      jobsUrl: link.origin + "/studio/" + slug + "?revision=" + encodeURIComponent(result.revisionId) + "#taches",
      testJobs: "The owner can test tasks before publishing. Use milk jobs --json for advisory results. No jobs ran during deployment.",
    }) };
}

export async function activate(operation: "promote" | "rollback", id: string, options: ActivationOptions = {}) {
  const schedules = operation === "rollback" ? "paused" : schedulePolicy(options, false);
  const link = project(manifestFrom().app);
  if (!link.base) fail("CHECKOUT_REQUIRED", "This directory is not linked to a published version. " + refresh(link));
  // The activation endpoint has no slug. Never act on a revision belonging
  // to another project, even when this user owns both.
  const detail = await request(link.origin, "detail", {}, link.slug);
  if (link.base.version === detail.version && link.base.revisionId !== detail.revisionId &&
      (detail.version || !detail.revisions.some(r => r.preview && r.id === link.base?.previewId))) {
    fail("CHECKOUT_REQUIRED", "This address no longer points to the same project. " + refresh(link));
  }
  if (detail.slug !== link.slug || !detail.revisions.some(revision => revision.id === id)) {
    fail("UNKNOWN_REVISION", "No such revision of " + link.slug + ". Use a revisionId from milk status --json, not a version number.");
  }
  const result = await explained(link, request(link.origin, operation, { version: link.base.version }, id, undefined, { schedules }));
  // Activating another author's revision or rolling back never rebases local edits.
  return record(link, result, false, operation === "rollback" || link.base.previewId !== id);
}
