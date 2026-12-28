import { parse } from "yaml";
import { ManifestSchema, type DeployInput, type Input } from "../../../../packages/core/src/index.js";
import type { baseForDraft } from "./drafts.js";
import { fail } from "./errors.js";

type Base = Awaited<ReturnType<typeof baseForDraft>>;

function webroot(base: Base) {
  return base.manifest.frontend.replace(/\/$/, "") + "/";
}

// Never imply that editing source code also rebuilds a compiled project.
// Match against the immutable served bytes, including for preview-only apps.
export function editorFiles(base: Base) {
  const { source, assets, manifest } = base;
  const root = webroot(base);
  const direct = !!assets["index.html"] && source[root + "index.html"] === assets["index.html"];
  const db = manifest.services?.database;
  const support = new Set(["milk.yaml", "milk/fixtures.json", db?.schema, db?.seed, manifest.design]);
  const editable = Object.keys(source).filter(path => {
    if (/\.(?:png|jpe?g|gif|webp|ico|woff2?|wasm)$/i.test(path)) return false;
    if (!path.startsWith(root)) return support.has(path);
    const file = path.slice(root.length);
    return direct && Object.hasOwn(assets, file) && source[path] === assets[file];
  }).sort();
  return { manifest, source, direct, editable };
}

export function editFiles(base: Base, patch: Input<"editDraft">): DeployInput {
  const { assets, source } = base;
  const allowed = new Set(editorFiles(base).editable);
  const root = webroot(base);
  for (const [path, content] of Object.entries(patch.files)) {
    if (!allowed.has(path)) fail(400, "INVALID_EDIT", "Select an editable source in this revision.");
    source[path] = content;
    if (path.startsWith(root)) assets[path.slice(root.length)] = content;
  }
  let manifest = base.manifest;
  if (Object.hasOwn(patch.files, "milk.yaml")) {
    try {
      manifest = ManifestSchema.parse(parse(Buffer.from(source["milk.yaml"], "base64").toString("utf8"),
        { maxAliasCount: 0, logLevel: "error" }));
    } catch {
      fail(400, "INVALID_MANIFEST", "Check the format and declarations in milk.yaml.");
    }
    if (manifest.app !== base.manifest.app || manifest.frontend !== base.manifest.frontend) {
      fail(400, "INVALID_MANIFEST", "Keep this project's address and frontend directory.");
    }
  }
  return { manifest, source, assets, version: patch.version, expectedRevisionId: patch.revisionId, mode: "draft" };
}
