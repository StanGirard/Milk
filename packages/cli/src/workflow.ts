import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { routes, SlugSchema, type DeployResult } from "../../core/src/index.js";
import { appUrl, defaultOrigin, originOf, request } from "./api.js";
import { fail } from "./errors.js";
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
    fail("LINK_MISMATCH", "Project slug or MILK_ORIGIN differs from the saved link.");
  }
  return link;
}

export function link(value: string) {
  const origin = originOf(value);
  const slug = manifestFrom().app;
  if (optional(stateFile)) {
    const previous = project(slug);
    if (previous.origin !== origin) fail("LINK_MISMATCH", "Already linked. Use a separate project directory.");
  } else {
    writeLink({ origin, slug });
  }
  return { origin, slug };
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

export async function access(mode?: string) {
  if (mode !== undefined && mode !== "private" && mode !== "organization") {
    fail("INVALID_AUDIENCE", "Choose private or organization.");
  }
  const { origin, slug, base } = project(manifestFrom().app);
  if (!base) fail("CHECKOUT_REQUIRED", "Check out an existing app or deploy before managing access.");
  const audience = mode === undefined
    ? await request(origin, "audience", {}, slug)
    : await request(origin, "setAudience", { organization: mode === "organization" }, slug);
  return { origin, slug, ...audience };
}

export async function create(template: string, slug: string) {
  const parsed = routes.starter.input.safeParse({ template, slug });
  if (!parsed.success) fail("INVALID_STARTER", "Choose pistes, signal or point-du-matin and a valid slug.");
  const origin = currentOrigin();
  const result = await request(origin, "starter", parsed.data);
  if (result.slug !== slug || result.preview || result.version !== 1 || result.url !== origin + "/apps/" + slug) {
    fail("BAD_RESPONSE", "Unexpected deployment result. Check live state before retrying.");
  }
  return { ...result, checkout: "milk checkout " + result.url };
}

export async function checkout(value: string, into?: string) {
  const { origin, slug } = appUrl(value);
  SlugSchema.parse(slug);
  const target = localRoot(into ?? slug);
  if (!target || (directory(dirname(target)) && inspect(target))) {
    fail("EXISTS", "Choose a new checkout directory.");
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
    fail("BAD_RESPONSE", "Unexpected deployment result. Check live state before retrying.");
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
  const { payload, skippedBinaryAssets } = snapshot(options.source);
  const notice = skippedBinaryAssets.length ? {
    skippedBinaryAssets,
    warnings: ["Unsupported binary or oversized media omitted from editable source and checkout. Use UTF-8 representations for rebuilds or supply assets through dist/ or the configured frontend."],
  } : {};
  const slug = payload.manifest.app;
  if (options.dryRun) {
    const artifact = options.artifact ? ".milk/artifact.json" : undefined;
    if (artifact) save(artifact, JSON.stringify(payload));
    return { dryRun: true, slug, artifact, ...notice, source: Object.keys(payload.source), assets: Object.keys(payload.assets) };
  }
  const link = project(slug);
  if (link.base && !options.preview) fail("PREVIEW_REQUIRED", "Use milk deploy --preview for updates.");
  if (options.preview && (!link.base || link.base.needsCheckout)) {
    fail("CHECKOUT_REQUIRED", "Check out the live app before proposing a revision.");
  }
  const result = await request(link.origin, "deploy", {
    ...payload, ...(link.base && { version: link.base.version, preview: true }),
  });
  return { ...record(link, result, !!options.preview), ...notice };
}

export async function activate(operation: "promote" | "rollback", id: string) {
  const link = project(manifestFrom().app);
  if (!link.base) fail("CHECKOUT_REQUIRED", "Check out the live app to pin its version.");
  // The activation endpoint has no slug. Never act on a revision belonging
  // to another project, even when this user owns both.
  const detail = await request(link.origin, "detail", {}, link.slug);
  if (detail.slug !== link.slug || !detail.revisions.some(revision => revision.id === id)) {
    fail("UNKNOWN_REVISION", "Choose a visible revision of the linked app.");
  }
  const result = await request(link.origin, operation, { version: link.base.version }, id);
  // Activating another author's revision or rolling back never rebases local edits.
  return record(link, result, false, operation === "rollback" || link.base.previewId !== id);
}
