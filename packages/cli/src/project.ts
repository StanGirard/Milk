import { existsSync, readdirSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { parseDocument } from "yaml";
import {
  DatabaseSchemaSchema, DeployInputSchema, ManifestSchema, SeedSchema,
  MAX_FILES, MAX_FILE_BYTES, MAX_ASSET_BYTES, MAX_SOURCE_BYTES, validateFiles,
  type ActionSignature, type Files, type Manifest,
} from "../../core/src/index.js";
import { hasArchiveCredential } from "../../core/src/credential.js";
import { ModelError, schemaModule } from "../../core/src/schema-module.js";
import { generateClient } from "../../sdk/src/generate.js";
import { analyze } from "../../core/src/analyze.js";
import { advise } from "./advice.js";
import { fail } from "./errors.js";
import { explainManifest, explainSchema, explainSeed, reservedName, seedProblem } from "./explain.js";
import { directory, inspect, optional, protectState, read, save } from "./files.js";

const excluded = /^(?:\.|node_modules$|coverage$|playwright-report$|test-results$|credentials?\b|secrets?\b|tokens?\b|id_(?:rsa|dsa|ed25519|ecdsa)|.*\.(?:pem|key|p12|pfx|log|sqlite3?|db|kdbx|jks|tgz|zip)$)/i;
// The publisher refuses an archive containing any of these other names.
const refused = /^(?:__macosx|__pycache__|credentials?|secrets?|private|real[-_]data|production[-_]data|service[-_]account|kubeconfig|netrc|passwd|shadow)(?:[._-]|$)|\.(?:env|local)(?:\.|$)|\.(?:keystore|sql|dump|bak|tar|gz|7z|rar|lnk|symlink)$/i;
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
// Never worth a mention when a visited directory contains them.
const routine = /^(?:\.ds_store|\.git.*|\.vite|node_modules|coverage|playwright-report|test-results|thumbs\.db)$/i;
const omitted = (name: string) => excluded.test(name) || refused.test(name);

function checkPath(file: string) {
  const parts = file.split("/");
  const shown = JSON.stringify(file);
  const blocked = parts.find(omitted);
  if (blocked && ![".", ".."].includes(blocked)) {
    fail("UNSAFE_PATH", "Refusing " + shown + ". Hidden files, dependencies and names used for credentials, databases or private data are never published. Rename " + JSON.stringify(blocked) + " if it is safe to share.");
  }
  if (parts.length > 64 || Buffer.byteLength(file) > 4096 || /[\\:<>?"*|\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(file) ||
      parts.some(part => !part || part === "__proto__" || /[. ]$/.test(part) || part.trim() !== part ||
        part.startsWith(".") || Buffer.byteLength(part) > 255 || reserved.test(part))) {
    fail("UNSAFE_PATH", "Refusing " + shown + ". Use a relative path inside the project, with / between names and names valid on every system.");
  }
}

// Match the publisher's archive signatures without bundling server code.
// A signature only exempts matching files from text validation.
const signatures: Record<string, RegExp> = {
  png: /^89504e470d0a1a0a/, jpg: /^ffd8ff/, jpeg: /^ffd8ff/, gif: /^47494638/,
  webp: /^52494646.{8}57454250/, woff: /^774f4646/, woff2: /^774f4632/,
  wasm: /^0061736d01000000/, ico: /^00000100/,
};

function supportedBinary(file: string, bytes: Buffer) {
  const ext = /\.([a-z0-9]+)$/i.exec(file)?.[1].toLowerCase();
  return ext && Object.hasOwn(signatures, ext) && signatures[ext].test(bytes.subarray(0, 12).toString("hex"));
}

// The publisher rejects these C0 bytes even in otherwise valid UTF-8.
const controls = /[\x00-\x08\x0b\x0e-\x1f]/;
const binary = (bytes: Buffer) => !isUtf8(bytes) || controls.test(bytes.toString("latin1"));
// Only unsupported media in the default frontend source roots are optional.
const optionalMediaExtensions = new Set([
  "pdf", "avif", "bmp", "heic", "heif", "tif", "tiff",
  "eot", "otf", "ttf",
  "aac", "flac", "m4a", "mp3", "oga", "ogg", "opus", "wav",
  "avi", "m4v", "mkv", "mov", "mp4", "mpeg", "mpg", "ogv", "webm",
]);

function optionalMedia(path: string) {
  const extension = extname(path).slice(1).toLowerCase();
  return /^(src|public|web)\//.test(path) && !Object.hasOwn(signatures, extension) &&
    optionalMediaExtensions.has(extension);
}

// Point at the line without ever printing it. The extra statement keeps a
// single line of code from being read as a whole key=value file.
function credentialLine(file: string, text: string) {
  const lines = text.split("\n");
  for (const suffix of ["\n;();", ""]) {
    const index = lines.findIndex(line => hasArchiveCredential(file, line + suffix));
    if (index >= 0) return ":" + (index + 1);
  }
  return "";
}

const textFile = /\.(?:html?|svg|[cm]?[jt]sx?|css|json|map|txt|xml|ya?ml|md|csv)$/i;
// Minifiers emit YAML's parser markers verbatim as one-character constants.
const yamlMarker = /=(["'])[\x02\x18\x1f]\1(?=[,;])/g;

function scan(file: string, bytes: Buffer, source: boolean) {
  const text = bytes.toString("latin1");
  if (hasArchiveCredential(file, text) ||
      (process.env.MILK_TOKEN && text.includes(process.env.MILK_TOKEN))) {
    fail("SECRET", "Possible credential in " + file + credentialLine(file, text) +
      ". Remove it before publishing. Apps never need a secret: use milk.connections for services. For a label or a sample, rename the key, such as passwordLabel.");
  }
  if (textFile.test(file) && !isUtf8(bytes)) {
    fail(source ? "BINARY_SOURCE" : "NOT_UTF8", file + " is not valid UTF-8. Convert it, for example with iconv -f WINDOWS-1252 -t UTF-8, and declare <meta charset=\"utf-8\"> in HTML.");
  }
  if (!source && /\.(?:html?|svg|[cm]?js|css|json|map|txt|xml|ya?ml)$/i.test(file) &&
      controls.test(/js$/i.test(file) ? text.replace(yamlMarker, "") : text)) {
    fail("NOT_TEXT", file + " contains control characters that the publisher refuses. Escape them, for example as \\x00 in a script.");
  }
  if (source && !supportedBinary(file, bytes) && binary(bytes)) {
    fail("BINARY_SOURCE", "Unsupported binary or mismatched signature in " + file +
      ". Use UTF-8 text, PNG, JPEG, GIF, WebP, ICO, WOFF, WOFF2 or WebAssembly with the matching extension, or keep the original out of the selected source.");
  }
}

function yaml(bytes: Buffer, file: string): unknown {
  const doc = parseDocument(bytes.toString(), { logLevel: "silent" });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) fail("INVALID_YAML", file + ": " + problem.message.split("\n")[0].replace(/:$/, "."));
  try {
    return doc.toJS({ maxAliasCount: 0 });
  } catch {
    fail("INVALID_YAML", file + ": YAML anchors and aliases are not supported. Write each value out.");
  }
}

function projectFile() {
  if (optional("milk.yaml")) return read("milk.yaml");
  let parent = process.cwd();
  while (parent !== dirname(parent)) {
    parent = dirname(parent);
    if (existsSync(join(parent, "milk.yaml"))) {
      fail("NO_PROJECT", "No milk.yaml in this directory. Run the command from the project root: cd " + JSON.stringify(parent));
    }
  }
  fail("NO_PROJECT", "No milk.yaml in this directory. Go to the project root, create an app with milk init <slug>, or retrieve one with milk checkout <url>.");
}

export function manifestFrom(bytes = projectFile()) {
  const value = yaml(bytes, "milk.yaml");
  const parsed = ManifestSchema.safeParse(value);
  if (!parsed.success) fail("INVALID_MANIFEST", explainManifest(parsed.error, value));
  const manifest = parsed.data;
  checkPath(manifest.frontend.replace(/\/$/, ""));
  for (const path of references(manifest)) checkPath(path);
  return manifest;
}

function references(manifest: Manifest) {
  const db = manifest.services?.database;
  return [manifest.design, db?.schema, db?.seed].filter((path): path is string => !!path);
}

// Hosted production ignores seed rows, so a published seed may disagree with
// its schema. Only compare them for the local project.
export function database(manifest: Manifest, load: (path: string) => Buffer = read, local = true) {
  const db = manifest.services?.database;
  if (!db) return;
  const bytes = load(db.schema);
  let value: unknown;
  try { value = schemaModule(db.schema, bytes.toString(), manifest.frontend)?.value ?? yaml(bytes, db.schema); }
  catch (error) {
    if (error instanceof ModelError) fail("INVALID_SCHEMA", error.message);
    throw error;
  }
  const schema = DatabaseSchemaSchema.safeParse(value);
  if (!schema.success) fail("INVALID_SCHEMA", explainSchema(schema.error, value, db.schema));
  const name = reservedName(schema.data, db.schema);
  if (name) fail("INVALID_SCHEMA", name);
  if (db.seed) {
    let rows: unknown;
    try {
      rows = JSON.parse(load(db.seed).toString());
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      fail("INVALID_SEED", db.seed + " is not valid JSON. Check quotes and trailing commas" +
        (/ at position \d+.*$/.exec(error.message)?.[0] ?? "") + ".");
    }
    const seed = SeedSchema.safeParse(rows);
    if (!seed.success) fail("INVALID_SEED", explainSeed(seed.error, db.seed));
    const problem = local && seedProblem(schema.data, seed.data, db.seed);
    if (problem) fail("INVALID_SEED", problem);
  }
  return schema.data;
}

export function types(contracts?: readonly ActionSignature[], automatic = false) {
  const manifest = manifestFrom();
  const schema = database(manifest);
  const file = "milk/client.ts";
  const previous = optional(file) ? read(file).toString() : undefined;
  if (previous !== undefined && !previous.startsWith("// Generated by Milk.")) {
    fail("EXISTS", "milk/client.ts was not generated by Milk. Move your module to another file, then run milk types again.");
  }
  const source = generateClient(schema?.tables, manifest.connections, manifest.services?.api, contracts, manifest.services?.imports);
  const stamp = "// Milk connected types " + createHash("sha256").update(JSON.stringify([
    schema, manifest.connections, manifest.services?.api, manifest.services?.imports,
  ])).digest("hex");
  if (automatic && previous?.includes("// Milk connected types ") && !contracts) {
    if (!previous.trimEnd().endsWith(stamp)) fail("STALE_TYPES", "The model changed. Refresh the connected client with milk types --connected.");
    return { file };
  }
  const code = contracts?.length ? source + "\n" + stamp + "\n" : source;
  if (previous !== code) save(file, code, true);
  return { file };
}

// Shared validation for local snapshots and untrusted checkout responses.
export function validateSource(manifest: Manifest, files: Files) {
  if (!validateFiles(files, "source")) fail("LIMIT", "Editable source exceeds 1,000 files, 5 MiB per file or 10 MiB in total.");
  const load = (path: string) => {
    if (!Object.hasOwn(files, path)) fail("MISSING_FILE", "Missing source: " + path);
    return Buffer.from(files[path], "base64");
  };
  const seen = new Set<string>();
  for (const path of Object.keys(files)) {
    checkPath(path);
    const key = path.normalize().toLowerCase();
    if (seen.has(key)) fail("UNSAFE_PATH", "Two source paths only differ by case or accents: " + JSON.stringify(path) + ". Rename one.");
    seen.add(key);
    scan(path, load(path), true);
  }
  if (!isDeepStrictEqual(manifest, manifestFrom(load("milk.yaml")))) {
    fail("INVALID_MANIFEST", "Source manifest differs from metadata.");
  }
  for (const path of references(manifest)) load(path);
  database(manifest, load, false);
}

type Collection = {
  frontend?: string;
  optionalRoots?: string[];
};

// Name the files that matter instead of asking the author to measure a tree.
function tooLarge(label: string, files: Files, limit: number): never {
  const sizes = Object.entries(files).map(([path, data]) => ({ path, size: Buffer.byteLength(data, "base64") }));
  if (sizes.length > MAX_FILES) {
    const folders = new Map<string, number>();
    for (const { path } of sizes) folders.set(dirname(path), (folders.get(dirname(path)) ?? 0) + 1);
    const [folder, count] = [...folders].toSorted((a, b) => b[1] - a[1])[0];
    fail("LIMIT", label + " exceeds 1,000 files, with at least " + count + " in " + folder + "/. Combine them or remove what the app does not need.");
  }
  const largest = sizes.toSorted((a, b) => b.size - a.size).slice(0, 3)
    .map(({ path, size }) => path + " (" + (size / 1048576).toFixed(1) + " MiB)");
  fail("LIMIT", label + " exceeds " + limit / 1048576 + " MiB in total. Largest files read so far: " + largest.join(", ") +
    ". Compress, split or remove what the app does not need.");
}

function collect(paths: string[], { frontend, optionalRoots = [] }: Collection = {}) {
  const skippedBinaryAssets: string[] = [];
  const excluded: string[] = [];
  const files: Files = Object.create(null);
  const limit = frontend ? MAX_ASSET_BYTES : MAX_SOURCE_BYTES;
  const label = frontend ? "Published directory " + frontend + "/" : "Editable source";
  let remaining = limit;
  let count = 0;
  const visited = new Map<string, number>();
  // Finder and some archives store decomposed accents. Read the original
  // name and publish the composed one, which browsers request.
  function visit(raw: string, fromDefaults: boolean) {
    const path = raw.normalize("NFC");
    checkPath(path);
    const file = frontend ? frontend + "/" + raw : raw;
    if (!directory(dirname(file))) {
      fail("MISSING_FILE", "Missing directory for " + file);
    }
    const stat = inspect(file);
    if (stat?.isDirectory()) {
      for (const name of readdirSync(file).sort()) {
        if (!omitted(name)) visit(raw + "/" + name, fromDefaults);
        else if (!routine.test(name)) excluded.push(file + "/" + name);
      }
      return;
    }
    // Two spellings of one name are either the same file or a collision.
    const known = visited.get(path);
    if (stat && known !== undefined && known !== stat.ino) {
      fail("UNSAFE_PATH", "Two files only differ by how their accents are encoded: " + JSON.stringify(file) + ". Rename one.");
    }
    if (stat) visited.set(path, stat.ino);
    if (!Object.hasOwn(files, path)) {
      const mayOmit = fromDefaults && optionalMedia(path);
      // Oversized optional files can never enter the archive. Omit by
      // metadata only after checking ancestors, the leaf and link count.
      if (mayOmit && stat?.isFile() && stat.nlink === 1 && stat.size > MAX_FILE_BYTES) {
        skippedBinaryAssets.push(path);
        return;
      }
      const bytes = read(file);
      if (mayOmit && binary(bytes)) {
        scan(file, bytes, false);
        skippedBinaryAssets.push(path);
        return;
      }
      remaining -= bytes.length;
      if (frontend) scan(file, bytes, false);
      files[path] = bytes.toString("base64");
      if (++count > MAX_FILES || remaining < 0) tooLarge(label, files, limit);
    }
  }
  for (const path of paths) visit(path.replace(/\/$/, ""), false);
  for (const path of optionalRoots) visit(path, true);
  return { files, skippedBinaryAssets, excluded };
}

const defaults = /^(?:src|public|web|milk|index\.html|components\.json|(?:README|DESIGN|AGENTS)\.md|(?:ts|js)config(?:\.[\w-]+)?\.json|[\w-]+\.config\.[cm]?[jt]s|[\w.-]+\.(?:spec|test)\.[cm]?[jt]sx?)$/;
const metadata = /^(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock)$/;

// Accept what shells complete: ./src, src/ and, on Windows, src\\page.
function selected(path: string) {
  const unix = process.platform === "win32" ? path.replaceAll("\\", "/") : path;
  return unix.replace(/^(?:\.\/)+(?=[^/])/, "");
}

function built() {
  try {
    return typeof JSON.parse(read("package.json").toString()).scripts?.build === "string";
  } catch {
    return false;
  }
}

// A Vite failure can leave yesterday's perfectly valid dist/ intact. Only
// projects built with the plugin have this local receipt. Neither the file
// nor its contents are ever sent to the server.
const receipt = ".milk/vite-build.json";
const marker = "Milk Vite build 1";
function digest(files: Files) {
  const hash = createHash("sha256");
  for (const name of Object.keys(files).sort()) hash.update(name).update("\0").update(files[name]).update("\0");
  return hash.digest("hex");
}

function inputs(manifest: Manifest) {
  const roots = readdirSync(".").filter(name => defaults.test(name) || metadata.test(name));
  const model = manifest.services?.database?.schema;
  const { files } = collect(["milk.yaml", ...(model ? [model] : [])], { optionalRoots: roots });
  for (const name of Object.keys(files)) {
    if (/^(?:README|AGENTS|DESIGN)\.md$|\.(?:spec|test)\.[cm]?[jt]sx?$/.test(name)) delete files[name];
  }
  return digest(files);
}

function buildState() {
  if (!optional(receipt)) return;
  try {
    const state = JSON.parse(read(receipt).toString());
    if (state?.format === marker) return { inputs: state.inputs as unknown, assets: state.assets as unknown };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  fail("EXISTS", "Unexpected " + receipt + ". Move it before building again.");
}

export function startBuild() {
  protectState(".");
  buildState();
  save(receipt, JSON.stringify({ format: marker }), true);
}

export function finishBuild(manifest: Manifest) {
  const before = inputs(manifest);
  return (assets: Files) => {
    if (before !== inputs(manifest)) fail("BUILD_REQUIRED", "Sources changed while building. Run npm run build again.");
    save(receipt, JSON.stringify({ format: marker, inputs: before, assets: digest(assets) }), true);
  };
}

export function snapshot(allow?: string[], contracts?: readonly ActionSignature[], building = false) {
  const manifest = manifestFrom();
  // Explain the project's own files before asking for a build.
  const schema = database(manifest);
  const frontend = manifest.frontend.replace(/\/$/, "");
  const isBuilt = built();
  const build = isBuilt ? "Run npm run build, then retry." : "Put the page there, or correct frontend in milk.yaml.";
  if (!directory(frontend)) fail("MISSING_FRONTEND", "The published directory " + frontend + "/ does not exist. " + build);
  const names = readdirSync(frontend).sort();
  const { files: assets, excluded: hidden } = collect(names.filter(name => !omitted(name)), { frontend });
  hidden.push(...names.filter(name => omitted(name) && !routine.test(name)).map(name => frontend + "/" + name));
  if (!Object.hasOwn(assets, "index.html")) fail("MISSING_INDEX", "Expected " + frontend + "/index.html, in lowercase. " + build);
  const root = readdirSync(".").sort();
  const required = ["milk.yaml", ...references(manifest), ...root.filter(name => metadata.test(name))];
  // Without a build step the published directory is itself the source.
  const optionalRoots = root.filter(name => defaults.test(name));
  if (!isBuilt && !/^(?:dist|build|out)$/.test(frontend) &&
      !optionalRoots.some(base => frontend === base || frontend.startsWith(base + "/"))) {
    // Include the selected directory only. A parent such as "client" may
    // also contain unrelated projects that must never enter the archive.
    optionalRoots.push(frontend);
  }
  const { files: source, skippedBinaryAssets, excluded } = collect([...required, ...(allow ?? []).map(selected)], {
    optionalRoots: allow ? [] : optionalRoots,
  });
  validateSource(manifest, source);
  const metadataOnly = /^(?:(?:README|AGENTS|DESIGN)\.md|(?:ts|js)config(?:\.[\w-]+)?\.json|[\w.-]+\.config\.[cm]?[jt]s|components\.json|milk\/(?:fixtures\.json|.*\.d\.ts))$/i;
  if (!Object.keys(source).some(path => !required.includes(path) && !metadataOnly.test(path))) {
    fail("MISSING_SOURCE", "No editable app files selected. Keep them in src/, public/ or web/, or name them with --source <path...>.");
  }
  const payload = DeployInputSchema.parse({ manifest, source, assets });
  const state = !building && buildState();
  if (state && (state.assets !== digest(assets) || state.inputs !== inputs(manifest))) {
    fail("BUILD_REQUIRED", "The last Vite build failed or no longer matches these sources and assets. Run npm run build, then retry.");
  }
  const kept = [...optionalRoots, ...required, frontend.split("/")[0]];
  const notIncluded = allow ? [] : root.filter(name => !omitted(name) && !routine.test(name) &&
    !kept.some(path => path === name || path.startsWith(name + "/")));
  return {
    payload, schema, skippedBinaryAssets, notIncluded,
    excluded: [...new Set([...hidden, ...excluded])].sort(),
    diagnostics: analyze(payload, schema, contracts), warnings: advise(payload, hidden),
  };
}
