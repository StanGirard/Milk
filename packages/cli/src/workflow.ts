import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { routes, SlugSchema, type DeployInput, type DeployResult } from "../../core/src/index.js";
import { appUrl, defaultOrigin, originOf, request } from "./api.js";
import { CliError, fail } from "./errors.js";
import { incompatible } from "./explain.js";
import { directory, inspect, jsonFile, localRoot, optional, protectState, save } from "./files.js";
import { manifestFrom, snapshot, validateSource } from "./project.js";

const stateFile = ".milk/link.json";
const pin = z.strictObject({
  version: z.int().positive(), revisionId: z.string().min(1),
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

export async function listApps() {
  const origin = currentOrigin();
  const { apps } = await request(origin, "apps", {});
  return { origin, apps: apps.map(app => ({ ...app, url: origin + "/apps/" + app.slug })) };
}

export async function status() {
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
  const url = origin + "/apps/" + slug;
  const { version, revisionId, role } = app;
  // Older servers do not record problems. The rest of the answer still helps.
  const problems = role === "viewer" ? undefined
    : await request(origin, "problems", {}, slug).then(result => result.problems, () => undefined);
  const base = local?.base;
  const upToDate = !!base && base.version === version && !base.needsCheckout;
  const revisions = app.revisions.map(({ id, createdAt, authorName, preview, baseVersion, changes }) => ({
    revisionId: id, createdAt, authorName, changes,
    // A preview can only be promoted onto the version it was built from.
    state: id === revisionId ? "live" : !preview ? "previous" : baseVersion === version ? "preview" : "outdated",
  }));
  return {
    slug, origin, published: true, url, studio: origin + "/studio/" + slug, role, version, revisionId,
    checkout: base && { version: base.version, revisionId: base.revisionId, previewId: base.previewId },
    upToDate, revisions, problems,
    next: !base ? "This directory is not a checkout of the published app. " + refresh({ origin, slug })
      : !upToDate ? "The live version changed since this checkout. " + refresh({ origin, slug })
      : role === "viewer" ? "Your account can use this app but not change it."
      : "Propose changes with milk deploy --preview --json. The owner activates one with milk promote <revisionId>.",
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
  return { origin, slug, ...audience };
}

export const templates = routes.starter.input.shape.template.options;

export async function create(template: string, slug: string) {
  const parsed = routes.starter.input.safeParse({ template, slug });
  if (!parsed.success) fail("INVALID_STARTER", `Expected milk create <template> <slug> with one of ${templates.join(", ")}, then a slug such as mon-app.`);
  const origin = currentOrigin();
  const result = await request(origin, "starter", parsed.data);
  if (result.slug !== slug || result.preview || result.version !== 1 || result.url !== origin + "/apps/" + slug) {
    fail("BAD_RESPONSE", "Unexpected deployment result. Check milk apps --json before retrying.");
  }
  return { ...result, checkout: "milk checkout " + result.url };
}

export async function checkout(value: string, into?: string) {
  const { origin, slug } = SlugSchema.safeParse(value).success ? { origin: currentOrigin(), slug: value } : appUrl(value);
  if (!SlugSchema.safeParse(slug).success) fail("INVALID_URL", "The address does not end with a valid app slug.");
  const target = localRoot(into ?? slug);
  if (!target || (directory(dirname(target)) && inspect(target))) {
    fail("EXISTS", (into ?? "./" + slug) + " already exists. Name a new directory: milk checkout " + origin + "/apps/" + slug + " --into " + slug + "-live");
  }
  const { manifest, source, revisionId, version } = await request(origin, "checkout", {}, slug);
  if (manifest.app !== slug) fail("BAD_RESPONSE", "Unexpected checkout slug.");
  validateSource(manifest, source);
  directory(dirname(target), true);
  mkdirSync(target, { mode: 0o700 });
  try {
    for (const [path, data] of Object.entries(source)) {
      save(join(target, path), Buffer.from(data, "base64"));
    }
    protectState(target);
    writeLink({ origin, slug, base: { revisionId, version } }, target);
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
  return { slug, version, revisionId, url: origin + "/apps/" + slug, directory: into ?? slug };
}

function record(link: Link, result: DeployResult, preview: boolean, needsCheckout = false) {
  const stableUrl = link.origin + "/apps/" + link.slug;
  const { version, revisionId } = result;
  const url = stableUrl + (preview ? "/preview/" + encodeURIComponent(revisionId) : "");
  if (result.slug !== link.slug || result.preview !== preview || result.url !== url ||
      version !== (link.base?.version ?? 0) + (preview ? 0 : 1)) {
    fail("BAD_RESPONSE", "Unexpected deployment result. Check milk apps --json before retrying.");
  }
  const base = preview ? { ...link.base!, previewId: revisionId } : { version, revisionId, needsCheckout };
  writeLink({ ...link, base });
  return { ...result, stableUrl, needsCheckout };
}

// Keep the project but forget a deleted app, so its next deploy creates a new one.
export function unlink(origin: string, slug: string) {
  if (!optional(stateFile)) return false;
  const link = linkSchema.parse(jsonFile(stateFile));
  if (link.origin !== origin || link.slug !== slug) return false;
  writeLink({ origin, slug });
  return true;
}

type DeployOptions = { preview?: boolean; dryRun?: boolean; artifact?: boolean; source?: string[] };
export async function deploy(options: DeployOptions) {
  if (options.artifact && !options.dryRun) fail("USAGE", "Use --artifact with --dry-run.");
  const { payload, skippedBinaryAssets, excluded, notIncluded, warnings } = snapshot(options.source);
  const notice = {
    ...(skippedBinaryAssets.length && { skippedBinaryAssets }),
    warnings: [...(skippedBinaryAssets.length ? ["Unsupported binary or oversized media omitted from editable source and checkout. Use UTF-8 representations for rebuilds or supply assets through dist/ or the configured frontend."] : []), ...warnings],
    excluded,
  };
  const slug = payload.manifest.app;
  if (options.dryRun) {
    const artifact = options.artifact ? ".milk/artifact.json" : undefined;
    if (artifact) save(artifact, JSON.stringify(payload));
    return { dryRun: true, slug, artifact, ...notice, notIncluded, source: Object.keys(payload.source), assets: Object.keys(payload.assets) };
  }
  const link = project(slug);
  if (link.base && !options.preview) fail("PREVIEW_REQUIRED", slug + " is already published. Propose the update with milk deploy --preview --json, then the owner runs milk promote <revisionId>.");
  if (options.preview && (!link.base || link.base.needsCheckout)) {
    fail("CHECKOUT_REQUIRED", link.base ? "Another version went live since this checkout. " + refresh(link)
      : "Nothing is published from this directory yet. Use milk deploy --json for a new app. For an existing one: " + refresh(link));
  }
  const result = await explained(link, request(link.origin, "deploy", {
    ...payload, ...(link.base && { version: link.base.version, preview: true }),
  }), payload);
  return { ...record(link, result, !!options.preview), ...notice };
}

export async function activate(operation: "promote" | "rollback", id: string) {
  const link = project(manifestFrom().app);
  if (!link.base) fail("CHECKOUT_REQUIRED", "This directory is not linked to a published version. " + refresh(link));
  // The activation endpoint has no slug. Never act on a revision belonging
  // to another project, even when this user owns both.
  const detail = await request(link.origin, "detail", {}, link.slug);
  if (detail.slug !== link.slug || !detail.revisions.some(revision => revision.id === id)) {
    fail("UNKNOWN_REVISION", "No such revision of " + link.slug + ". Use a revisionId from milk status --json, not a version number.");
  }
  const result = await explained(link, request(link.origin, operation, { version: link.base.version }, id));
  // Activating another author's revision or rolling back never rebases local edits.
  return record(link, result, false, operation === "rollback" || link.base.previewId !== id);
}
