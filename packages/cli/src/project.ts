import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isUtf8 } from "node:buffer";
import { parseDocument } from "yaml";
import {
  DatabaseSchemaSchema, DeployInputSchema, ManifestSchema, SeedSchema,
  MAX_FILES, MAX_ASSET_BYTES, MAX_SOURCE_BYTES, validateFiles,
  type Files, type Manifest,
} from "../../core/src/index.js";
import { generateClient } from "../../sdk/src/generate.js";
import { fail } from "./errors.js";
import { directory, inspect, optional, read, save } from "./files.js";

const excluded = /^(?:\.|node_modules$|coverage$|playwright-report$|test-results$|credentials?\b|secrets?\b|tokens?\b|id_(?:rsa|dsa|ed25519|ecdsa)|.*\.(?:pem|key|p12|pfx|log|sqlite3?|db|kdbx|jks|tgz|zip)$)/i;
const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function checkPath(file: string) {
  const parts = file.split("/");
  if (parts.length > 64 || /[\\:\x00-\x1f\x7f]/.test(file) ||
      parts.some(part => !part || part === "__proto__" || /[. ]$/.test(part) ||
        excluded.test(part) || reserved.test(part))) {
    fail("UNSAFE_PATH", "Refusing unsafe, hidden or credential paths.");
  }
}

// Match literal assignments, not variable references, equality tests or
// password field metadata in a minified JSX bundle.
const credential = String.raw`(?<![\w-])(?:\w+_)?(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|authorization|database_url|access[_-]?key|clientSecret|accessToken|authToken)\b`;
const sensitive = [
  /(?:_authToken|_password)\s*=\s*\S+/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-|AKIA|ASIA)[a-zA-Z0-9_-]{12,}/,
  /\bBearer\s+[a-z0-9._~+/-]{8,}/i,
  /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/]+:[^\s/]+@/i,
  new RegExp(credential + /\s*=\s*["'`][^"'`\r\n]+/.source, "i"),
  new RegExp(/(?:^|[,{])\s*["']?/.source + credential + /["']?\s*:\s*["'`][^"'`\r\n]+/.source, "im"),
  new RegExp(/^\s*(?:export\s+)?/.source + credential + /\s*[:=]\s*[\w./+~-]+\s*;?\s*$/.source, "im"),
  /\bmilk_(?:cli_)?[a-z0-9_-]{24,}/i,
  /\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/,
];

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

const binary = (bytes: Buffer) => !isUtf8(bytes) || /[\x00-\x08\x0b\x0e-\x1f]/.test(bytes.toString("latin1"));
const optionalMediaType = /^(?:src|public|web)\/.+\.(?:avif|bmp|ttf|otf|eot|mp[34]|wav|ogg|webm)$/i;

function scan(file: string, bytes: Buffer, source: boolean) {
  const text = bytes.toString("latin1");
  if (sensitive.some(pattern => pattern.test(text)) ||
      (process.env.MILK_TOKEN && text.includes(process.env.MILK_TOKEN))) {
    fail("SECRET", "Possible credential in " + file + ". Remove it before publishing.");
  }
  if (source && !supportedBinary(file, bytes) && binary(bytes)) {
    fail("BINARY_SOURCE", "Unsupported binary or mismatched signature in " + file +
      ". Use UTF-8, a supported binary format, or build into dist/.");
  }
}

function yaml(bytes: Buffer, file: string): unknown {
  try {
    const doc = parseDocument(bytes.toString(), { logLevel: "silent" });
    if (doc.errors.length || doc.warnings.length) throw new Error();
    return doc.toJS({ maxAliasCount: 0 });
  } catch {
    fail("INVALID_YAML", "Invalid YAML or unsupported alias in " + file);
  }
}

export function manifestFrom(bytes = read("milk.yaml")) {
  const parsed = ManifestSchema.safeParse(yaml(bytes, "milk.yaml"));
  if (!parsed.success) fail("INVALID_MANIFEST", "Check milk.yaml field " + parsed.error.issues[0].path.join("."));
  const manifest = parsed.data;
  checkPath(manifest.frontend.replace(/\/$/, ""));
  for (const path of references(manifest)) checkPath(path);
  return manifest;
}

function references(manifest: Manifest) {
  const db = manifest.services?.database;
  return [manifest.design, db?.schema, db?.seed].filter((path): path is string => !!path);
}

function database(manifest: Manifest, load: (path: string) => Buffer) {
  const db = manifest.services?.database;
  if (!db) return;
  const schema = DatabaseSchemaSchema.safeParse(yaml(load(db.schema), db.schema));
  if (!schema.success) fail("INVALID_SCHEMA", "Check tables and columns in " + db.schema);
  if (db.seed) {
    const bytes = load(db.seed);
    try {
      SeedSchema.parse(JSON.parse(bytes.toString()));
    } catch {
      fail("INVALID_SEED", "Invalid database seed in " + db.seed);
    }
  }
  return schema.data;
}

export function types() {
  const manifest = manifestFrom();
  const schema = database(manifest, read);
  const file = "milk/client.ts";
  if (optional(file) && !read(file).toString().startsWith("// Generated by Milk.")) {
    fail("EXISTS", "Preserve your custom milk/client.ts before generating types.");
  }
  save(file, generateClient(schema?.tables, manifest.connections), true);
  return { file };
}

// Shared validation for local snapshots and untrusted checkout responses.
export function validateSource(manifest: Manifest, files: Files) {
  if (!validateFiles(files, "source")) fail("LIMIT", "Source exceeds Milk file limits.");
  const load = (path: string) => {
    if (!Object.hasOwn(files, path)) fail("MISSING_FILE", "Missing source: " + path);
    return Buffer.from(files[path], "base64");
  };
  const seen = new Set<string>();
  for (const path of Object.keys(files)) {
    checkPath(path);
    const key = path.normalize().toLowerCase();
    if (seen.has(key)) fail("UNSAFE_PATH", "Ambiguous source names.");
    seen.add(key);
    scan(path, load(path), true);
  }
  if (!isDeepStrictEqual(manifest, manifestFrom(load("milk.yaml")))) {
    fail("INVALID_MANIFEST", "Source manifest differs from metadata.");
  }
  for (const path of references(manifest)) load(path);
  database(manifest, load);
}

type Collection = {
  frontend?: string;
  optionalRoots?: string[];
};

function collect(paths: string[], { frontend, optionalRoots = [] }: Collection = {}) {
  const skippedBinaryAssets: string[] = [];
  const files: Files = Object.create(null);
  let remaining = frontend ? MAX_ASSET_BYTES : MAX_SOURCE_BYTES;
  let count = 0;
  function visit(path: string, optionalMedia: boolean) {
    checkPath(path);
    const file = frontend ? frontend + "/" + path : path;
    if (!directory(dirname(file))) {
      fail("MISSING_FILE", "Missing directory for " + file);
    }
    if (inspect(file)?.isDirectory()) {
      for (const name of readdirSync(file).sort()) {
        if (excluded.test(name)) continue;
        visit(path + "/" + name, optionalMedia);
      }
    } else if (!Object.hasOwn(files, path)) {
      const bytes = read(file);
      // Only optional defaults may omit media outside the publisher's
      // source formats. A malformed supported file must fail validation.
      if (optionalMedia && optionalMediaType.test(path) && binary(bytes)) {
        scan(file, bytes, false);
        skippedBinaryAssets.push(path);
        return;
      }
      remaining -= bytes.length;
      if (++count > MAX_FILES || remaining < 0) fail("LIMIT", "Too many files or bytes.");
      if (frontend) scan(file, bytes, false);
      files[path] = bytes.toString("base64");
    }
  }
  for (const path of paths) visit(path.replace(/\/$/, ""), false);
  for (const path of optionalRoots) visit(path, true);
  return { files, skippedBinaryAssets };
}

const defaults = /^(?:src|public|web|milk|index\.html|components\.json|(?:README|DESIGN|AGENTS)\.md|(?:ts|js)config(?:\.[\w-]+)?\.json|(?:vite|postcss|tailwind)\.config\.[cm]?[jt]s|[\w.-]+\.(?:spec|test)\.[cm]?[jt]sx?)$/;
const metadata = /^(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock)$/;

export function snapshot(allow?: string[]) {
  const manifest = manifestFrom();
  const frontend = manifest.frontend.replace(/\/$/, "");
  if (!directory(frontend)) fail("MISSING_FRONTEND", "Build the frontend directory first: " + frontend);
  const { files: assets } = collect(readdirSync(frontend).filter(name => !excluded.test(name)).sort(), { frontend });
  if (!Object.hasOwn(assets, "index.html")) fail("MISSING_INDEX", "Expected " + frontend + "/index.html");
  const root = readdirSync(".").sort();
  const required = ["milk.yaml", ...references(manifest), ...root.filter(name => metadata.test(name))];
  const { files: source, skippedBinaryAssets } = collect([...required, ...(allow ?? [])], {
    optionalRoots: allow ? [] : root.filter(name => defaults.test(name)),
  });
  validateSource(manifest, source);
  if (!Object.keys(source).some(path => !required.includes(path))) {
    fail("MISSING_SOURCE", "Select editable app files with --source.");
  }
  const payload = DeployInputSchema.parse({ manifest, source, assets });
  return { payload, skippedBinaryAssets };
}
