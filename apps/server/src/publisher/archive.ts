import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { HTTPException } from "hono/http-exception";
import { parse } from "yaml";
import {
  DatabaseSchemaSchema, DeployInputSchema, ManifestSchema, SeedSchema,
  type DeployInput, type Files, type Manifest,
} from "../../../../packages/core/src/index.js";

export function fail(status: 400 | 403 | 404 | 409 | 503, code: string, message: string): never {
  throw new HTTPException(status, { res: Response.json({ error: { code, message } }, { status }) });
}

const privateName = /^(?:node_modules|__macosx|__pycache__|id_(?:rsa|ed25519|dsa|ecdsa)|credentials?|secrets?|private|real[-_]data|production[-_]data|env)(?:\.|$)|\.(?:pem|key|pfx|p12|keystore|sqlite3?|db|sql|dump|bak|zip|tar|gz|tgz|7z|rar|lnk|symlink)$/i;
const secret = /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-)[\w-]{16,}|AKIA[A-Z0-9]{16}|Bearer\s+[\w.+/=-]{12,}|:\/\/[^/\s:@]+:[^/\s@]+@|(?:password|passwd|secret|token|api[_-]?key|database_url|authorization)["']?\s*[:=]\s*["']?[^\s"',;{}]{4,}/i;

function checkTree(files: Files, source: boolean) {
  const paths = new Map<string, string>();
  for (const [path, encoded] of Object.entries(files)) {
    if (path !== path.normalize("NFC") || Buffer.byteLength(path) > 4096 ||
        /[\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(path)) throw Error();
    let prefix = "";
    for (const part of path.split("/")) {
      if (part.startsWith(".") || part.endsWith(".") || part.trim() !== part ||
          Buffer.byteLength(part) > 255 || privateName.test(part) ||
          /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)|[<>?"*|]/i.test(part)) throw Error();
      prefix = prefix ? prefix + "/" + part : part;
      const key = prefix.toLowerCase();
      if ((paths.has(key) && paths.get(key) !== prefix) ||
          (prefix !== path && Object.hasOwn(files, prefix))) throw Error();
      paths.set(key, prefix);
    }

    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded || secret.test(bytes.toString("latin1"))) throw Error();
    // Only identified binary formats may bypass UTF-8 validation in editable trees.
    const signature = bytes.subarray(0, 12).toString("hex");
    const binary = /\.(png|jpe?g|gif|webp|woff2?|wasm|ico)$/i.exec(path)?.[1].toLowerCase();
    const magic: Record<string, RegExp> = {
      png: /^89504e470d0a1a0a/, jpg: /^ffd8ff/, jpeg: /^ffd8ff/, gif: /^47494638/,
      webp: /^52494646.{8}57454250/, woff: /^774f4646/, woff2: /^774f4632/,
      wasm: /^0061736d01000000/, ico: /^00000100/,
    };
    if (binary && magic[binary].test(signature)) continue;
    if (source || /\.(html?|svg|[cm]?js|css|json|map|txt|xml|ya?ml)$/i.test(path)) {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (/[\x00-\x08\x0b\x0e-\x1f]/.test(text)) throw Error();
    }
  }
}

function read(files: Files, path: string) {
  if (!Object.hasOwn(files, path)) throw Error();
  return Buffer.from(files[path], "base64").toString("utf8");
}

function yaml(files: Files, path: string): unknown {
  return parse(read(files, path), { maxAliasCount: 0, logLevel: "error" });
}

export function database(manifest: Manifest, source: Files) {
  const db = manifest.services?.database;
  if (!db) return;
  const schema = DatabaseSchemaSchema.parse(yaml(source, db.schema));
  const seed = db.seed ? SeedSchema.parse(JSON.parse(read(source, db.seed))) : undefined;
  return { schema, seed };
}

export function validateArchive(value: unknown) {
  try {
    const input = DeployInputSchema.parse(value);
    checkTree(input.source, true);
    checkTree(input.assets, false);
    const { manifest, source } = input;
    if (!isDeepStrictEqual(manifest, ManifestSchema.parse(yaml(source, "milk.yaml"))) ||
        !input.assets["index.html"] || (manifest.design && !Object.hasOwn(source, manifest.design))) throw Error();
    return { input, db: database(manifest, source), digest: archiveHash(input) };
  } catch {
    fail(400, "INVALID_ARCHIVE", "Invalid project archive");
  }
}

// Canonical base64 and sorted [path, content] pairs bind both tree boundaries and names.
export function archiveHash({ source, assets }: Pick<DeployInput, "source" | "assets">) {
  const hash = createHash("sha256");
  for (const tree of [source, assets]) {
    hash.update("[");
    for (const path of Object.keys(tree).sort()) hash.update(JSON.stringify([path, tree[path]]));
    hash.update("]");
  }
  return hash.digest("hex");
}
