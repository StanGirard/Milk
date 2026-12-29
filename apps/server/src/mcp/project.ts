import { isUtf8 } from "node:buffer";
import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import {
  DatabaseSchemaSchema, ManifestSchema, SeedSchema, validateFiles, type Files, type Manifest,
} from "../../../../packages/core/src/index.js";
import { hasArchiveCredential } from "../../../../packages/core/src/credential.js";
import { modelPaths, ModelError, schemaModule } from "../../../../packages/core/src/schema-module.js";
import { reservedName } from "../data/validation.js";
import { rejectedFile } from "../publisher/archive.js";

// A mistake the agent can fix. The message is returned as a tool result.
export class ToolError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export function refuse(code: string, message: string): never {
  throw new ToolError(code, message);
}

export type Project = { source: Files; assets: Files; frontend?: string };
export type Changes = {
  files?: { path: string; content: string; encoding?: "utf8" | "base64" }[];
  edits?: { path: string; find: string; replace: string }[];
  remove?: string[];
};

// The publisher accepts text and these binary formats as editable source.
// Other served files, such as a font or a video, are only kept as assets.
const sourceBinary = /\.(?:png|jpe?g|gif|webp|woff2?|wasm|ico)$/i;
function isText(encoded: string) {
  const bytes = Buffer.from(encoded, "base64");
  return isUtf8(bytes) && !bytes.includes(0);
}
const metadata = /^(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock|[\w-]+\.md)$/;
const text = (encoded: string) => Buffer.from(encoded, "base64").toString("utf8");
const folder = (path: string) => path.replace(/\/$/, "") + "/";
const clean = (path: string) => path.replace(/^\.\//, "");

function references({ design, services }: Manifest) {
  return [design, services?.database?.schema, services?.database?.seed].filter(path => path !== undefined);
}

function check<T>(file: string, schema: z.ZodType<T>, parse: () => unknown): T {
  let value;
  try {
    value = parse();
  } catch (error) {
    if (error instanceof ToolError) throw error;
    if (error instanceof ModelError) refuse("INVALID_FILE", error.message);
    refuse("INVALID_FILE", file + " cannot be parsed");
  }
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const problems = result.error.issues.slice(0, 5).map(issue => (issue.path.join(".") || "root") + ": " + issue.message);
  refuse("INVALID_FILE", file + " is invalid. " + problems.join("; "));
}

function yaml(file: string, encoded: string) {
  return () => {
    const document = parseDocument(text(encoded), { logLevel: "silent" });
    if (document.errors.length) refuse("INVALID_FILE", file + ": " + document.errors[0].message);
    return document.toJS({ maxAliasCount: 0 }) as unknown;
  };
}

export function defaultManifest(app: string, paths: string[], name?: string, description?: string) {
  const found = modelPaths.filter(path => paths.includes(path));
  if (found.length > 1) refuse("AMBIGUOUS_SCHEMA", "Choose one model in milk.yaml under services.database.schema.");
  return stringify({
    app, name, description, frontend: "web",
    ...(paths.includes("DESIGN.md") && { design: "DESIGN.md" }),
    ...(found.length && { services: { database: { schema: found[0], ...(paths.includes("milk/seed.json") && { seed: "milk/seed.json" }) } } }),
  });
}

// Work on one tree of project files. Built files stay out of the source
// that other editors retrieve, as with the CLI.
export function change(base: Project, { files = [], edits = [], remove = [] }: Changes) {
  const tree = new Map(Object.entries(base.source));
  const built = new Set<string>();
  if (base.frontend) {
    for (const [name, content] of Object.entries(base.assets)) {
      const path = folder(base.frontend) + name;
      if (tree.has(path)) continue;
      built.add(path);
      tree.set(path, content);
    }
  }
  const touched = new Set<string>();
  const removed = new Set(remove.map(clean));
  for (const path of removed) {
    if (!tree.delete(path)) refuse("NOT_FOUND", "Cannot remove missing file " + path);
    touched.add(path);
  }
  const sent = new Set<string>();
  for (const { path: name, content, encoding } of files) {
    const path = clean(name);
    if (sent.has(path)) refuse("INVALID_INPUT", path + " is sent twice");
    sent.add(path);
    if (sourceBinary.test(path) && encoding !== "base64") {
      refuse("INVALID_INPUT", path + " is a binary format. Send it with encoding base64");
    }
    tree.set(path, encoding === "base64" ? content : Buffer.from(content).toString("base64"));
    touched.add(path);
  }
  // Decode and encode each edited file once, however many edits it receives.
  const edited = new Map<string, string>();
  for (const { path: name, find, replace } of edits) {
    const path = clean(name);
    const content = tree.get(path);
    if (content === undefined) refuse("NOT_FOUND", "Cannot edit missing file " + path);
    if (!edited.has(path) && !isText(content)) refuse("EDIT_MISMATCH", path + " is a binary file. Send it again in files");
    const parts = (edited.get(path) ?? text(content)).split(find);
    if (parts.length !== 2) {
      refuse("EDIT_MISMATCH", `The text to find occurs ${parts.length - 1} times in ${path}. It must occur exactly once`);
    }
    edited.set(path, parts.join(replace));
    touched.add(path);
  }
  for (const [path, content] of edited) tree.set(path, Buffer.from(content).toString("base64"));

  const encoded = tree.get("milk.yaml") ?? refuse("MISSING_FILE", "Missing milk.yaml");
  const manifest: Manifest = check("milk.yaml", ManifestSchema, yaml("milk.yaml", encoded));
  const root = folder(manifest.frontend);
  // A directory of compiled files is not editable source. Without a build
  // here, a change to its sources needs the matching compiled files.
  const hasSource = (served: string) => Object.keys(base.source).some(path => path.startsWith(served));
  const compiled = base.frontend && folder(base.frontend) === root
    ? !hasSource(root) : /(?:^|\/)(?:dist|build|out)\//.test(root);
  if (base.frontend && hasSource(folder(base.frontend))) {
    const lost = [...built].find(path => tree.has(path) && !path.startsWith(root));
    if (lost) refuse("MISSING_FILE", `${lost} is only stored as a served file. Send it again under ${root}, and remove the old path`);
  }
  const source: Files = Object.create(null);
  const assets: Files = Object.create(null);
  for (const [path, content] of tree) {
    const served = path.startsWith(root);
    if (served) assets[path.slice(root.length)] = content;
    const editable = !compiled && (sourceBinary.test(path) || isText(content));
    const kept = served ? editable && (!built.has(path) || touched.has(path)) : !built.has(path);
    if (kept) source[path] = content;
  }
  // A directly editable HTML shell can still load a compiled application.
  // Never report a source-only fix while serving the previous JavaScript.
  const bundles = [...built].filter(path => /\.(?:[cm]?js|css)$/.test(path));
  if (!compiled && bundles.length && [...touched].some(path => !path.startsWith(root) &&
      /\.(?:[cm]?[jt]sx?|css|vue|svelte)$/.test(path) && !path.startsWith("milk/")) &&
      ![...touched].some(path => path.startsWith(root) && /\.(?:[cm]?js|css)$/.test(path) &&
        tree.has(path) && tree.get(path) !== base.assets[path.slice(root.length)])) {
    refuse("BUILD_REQUIRED", "Rebuild the compiled modules used by this page and send the changed assets, or use the Milk CLI");
  }
  if (compiled && base.frontend && ![...touched].some(path => path.startsWith(root)) &&
      [...touched].some(path => ![...references(manifest), "milk.yaml"].includes(path) &&
        !path.startsWith("milk/") && !path.endsWith(".md"))) {
    refuse("BUILD_REQUIRED", `This app is compiled into ${root}. Also send the rebuilt files, or use the Milk CLI`);
  }
  return { manifest, source, assets, touched: touched.size };
}

// The publisher repeats every check and stays authoritative. These explain
// the mistakes an agent can correct by itself.
export function review({ manifest, source, assets }: { manifest: Manifest; source: Files; assets: Files }, slug: string, token: string) {
  if (manifest.app !== slug) refuse("INVALID_FILE", `milk.yaml must declare app: ${slug}`);
  if (!Object.hasOwn(assets, "index.html")) {
    refuse("MISSING_FILE", `Missing ${folder(manifest.frontend)}index.html, the page Milk opens`);
  }
  if (!validateFiles(source, "source") || !validateFiles(assets, "assets")) {
    refuse("TOO_LARGE", "Send up to 1,000 files. Keep each file under 5 MiB, sources under 10 MiB and served files under 20 MiB");
  }
  const described = references(manifest);
  if (Object.keys(source).every(path => path === "milk.yaml" || described.includes(path) || metadata.test(path))) {
    refuse("MISSING_FILE", "Include the editable sources, not only compiled files, so others can change the app");
  }
  for (const [tree, editable] of [[source, true], [assets, false]] as const) {
    for (const [path, encoded] of Object.entries(tree)) {
      const bytes = Buffer.from(encoded, "base64");
      // The caller's own token is opaque, so no pattern can recognize it.
      if (path.includes(token) || bytes.includes(token)) {
        refuse("SECRET", "A file contains the Milk token of this connection. Remove it and tell the person to revoke that token");
      }
      if (hasArchiveCredential(path, bytes.toString("latin1"))) {
        refuse("SECRET", `${path} looks like it contains a password, key or token. Remove it. Rename a field if it is a false alarm`);
      }
    }
    const rejected = rejectedFile(tree, editable);
    if (rejected !== undefined) {
      refuse("INVALID_FILE", `${rejected} has a name or content Milk does not accept. Avoid hidden, private, archive and ` +
        "database file names. Text must be UTF-8 and an image or font must match its extension");
    }
  }
  const load = (path: string) => Object.hasOwn(source, path) ? source[path]
    : refuse("MISSING_FILE", `milk.yaml refers to ${path}, which is missing`);
  if (manifest.design) load(manifest.design);
  const database = manifest.services?.database;
  if (!database) return;
  const encoded = load(database.schema);
  const schema = check(database.schema, DatabaseSchemaSchema, () =>
    schemaModule(database.schema, text(encoded), manifest.frontend)?.value ?? yaml(database.schema, encoded)());
  const reserved = reservedName(schema);
  if (reserved) refuse("INVALID_FILE", `${database.schema} uses the reserved name ${reserved}. Rename that table or column`);
  const { seed } = database;
  if (seed) check(seed, SeedSchema, () => JSON.parse(text(load(seed))));
}

// Return complete text files up to a budget. The rest is listed by size.
export function print(files: Files, paths: string[]) {
  let budget = paths.length === 1 ? 400_000 : 120_000;
  return paths.map(path => {
    if (!Object.hasOwn(files, path)) refuse("NOT_FOUND", "No source file named " + path);
    const bytes = Buffer.from(files[path], "base64");
    let content;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return `=== ${path} (binary, ${bytes.length} bytes) ===`;
    }
    if (content.includes("\0")) return `=== ${path} (binary, ${bytes.length} bytes) ===`;
    if (content.length > budget) {
      const hint = paths.length === 1 ? "too large to read here. Use the Milk CLI" : "not shown. Read it alone";
      return `=== ${path} (${bytes.length} bytes, ${hint}) ===`;
    }
    budget -= content.length;
    return `=== ${path} ===\n${content}`;
  }).join("\n\n");
}
