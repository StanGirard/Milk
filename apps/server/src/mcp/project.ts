import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import {
  DatabaseSchemaSchema, ManifestSchema, SeedSchema, validateFiles, type Files, type Manifest,
} from "../../../../packages/core/src/index.js";
import { hasArchiveCredential } from "../../../../packages/core/src/credential.js";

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

// Served media that the publisher does not accept as editable source.
const media = /\.(?:avif|ttf|otf|mp3|mp4|webm|ogg)$/i;
const text = (encoded: string) => Buffer.from(encoded, "base64").toString("utf8");
const folder = (path: string) => path.replace(/\/$/, "") + "/";
const clean = (path: string) => path.replace(/^\.\//, "");

function check<T>(file: string, schema: z.ZodType<T>, parse: () => unknown): T {
  let value;
  try {
    value = parse();
  } catch (error) {
    if (error instanceof ToolError) throw error;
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
  return stringify({
    app, name, description, frontend: "web",
    ...(paths.includes("DESIGN.md") && { design: "DESIGN.md" }),
    ...(paths.includes("milk/schema.yaml") && { services: { database: { schema: "milk/schema.yaml" } } }),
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
      if (!tree.has(path)) built.add(path);
      tree.set(path, content);
    }
  }
  const touched = new Set<string>();
  for (const path of remove.map(clean)) {
    if (!tree.delete(path)) refuse("NOT_FOUND", "Cannot remove missing file " + path);
    touched.add(path);
  }
  for (const { path: name, content, encoding } of files) {
    const path = clean(name);
    tree.set(path, encoding === "base64" ? content : Buffer.from(content).toString("base64"));
    touched.add(path);
  }
  for (const { path: name, find, replace } of edits) {
    const path = clean(name);
    const content = tree.get(path);
    if (content === undefined) refuse("NOT_FOUND", "Cannot edit missing file " + path);
    const parts = text(content).split(find);
    if (parts.length !== 2) {
      refuse("EDIT_MISMATCH", `The text to find occurs ${parts.length - 1} times in ${path}. It must occur exactly once`);
    }
    tree.set(path, Buffer.from(parts.join(replace)).toString("base64"));
    touched.add(path);
  }

  const encoded = tree.get("milk.yaml") ?? refuse("MISSING_FILE", "Missing milk.yaml");
  const manifest: Manifest = check("milk.yaml", ManifestSchema, yaml("milk.yaml", encoded));
  const root = folder(manifest.frontend);
  // A directory of compiled files is not editable source. Without a build
  // here, a change to its sources needs the matching compiled files.
  const compiled = base.frontend && folder(base.frontend) === root
    ? !Object.keys(base.source).some(path => path.startsWith(root))
    : /^(?:dist|build|out)\//.test(root);
  const source: Files = Object.create(null);
  const assets: Files = Object.create(null);
  for (const [path, content] of tree) {
    const served = path.startsWith(root);
    if (served) assets[path.slice(root.length)] = content;
    const kept = served ? !compiled && !media.test(path) && (!built.has(path) || touched.has(path)) : !built.has(path);
    if (kept) source[path] = content;
  }
  if (compiled && base.frontend && ![...touched].some(path => path.startsWith(root)) &&
      [...touched].some(path => path !== "milk.yaml" && !path.startsWith("milk/") && !path.endsWith(".md"))) {
    refuse("BUILD_REQUIRED", `This app is compiled into ${root}. Also send the rebuilt files, or use the Milk CLI`);
  }
  return { manifest, source, assets, touched: touched.size };
}

// The publisher repeats every check and stays authoritative. These explain
// the mistakes an agent can correct by itself.
export function review({ manifest, source, assets }: { manifest: Manifest; source: Files; assets: Files }, slug: string) {
  if (manifest.app !== slug) refuse("INVALID_FILE", `milk.yaml must declare app: ${slug}`);
  if (!Object.hasOwn(assets, "index.html")) {
    refuse("MISSING_FILE", `Missing ${folder(manifest.frontend)}index.html, the page Milk opens`);
  }
  if (!validateFiles(source, "source") || !validateFiles(assets, "assets")) {
    refuse("TOO_LARGE", "Keep each file under 5 MiB, sources under 10 MiB and served files under 20 MiB");
  }
  if (Object.keys(source).every(path => path === "milk.yaml")) {
    refuse("MISSING_FILE", "Include the editable sources, not only compiled files, so others can change the app");
  }
  for (const tree of [source, assets]) {
    for (const [path, encoded] of Object.entries(tree)) {
      if (hasArchiveCredential(path, Buffer.from(encoded, "base64").toString("latin1"))) {
        refuse("SECRET", `${path} looks like it contains a password, key or token. Remove it. Rename a field if it is a false alarm`);
      }
    }
  }
  const load = (path: string) => Object.hasOwn(source, path) ? source[path]
    : refuse("MISSING_FILE", `milk.yaml refers to ${path}, which is missing`);
  if (manifest.design) load(manifest.design);
  const database = manifest.services?.database;
  if (!database) return;
  check(database.schema, DatabaseSchemaSchema, yaml(database.schema, load(database.schema)));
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
    if (content.length > budget) return `=== ${path} (${bytes.length} bytes, not shown. Read it alone or edit it with find and replace) ===`;
    budget -= content.length;
    return `=== ${path} ===\n${content}`;
  }).join("\n\n");
}
