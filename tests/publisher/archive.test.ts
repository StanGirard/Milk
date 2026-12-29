import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { MAX_FILE_BYTES, MAX_FILES, type Files } from "../../packages/core/src/index.js";
import { validateArchive } from "../../apps/server/src/publisher/archive.js";

const encode = (value: string) => Buffer.from(value).toString("base64");
const manifest = { app: "notes", frontend: "web" };
const source = { "milk.yaml": encode(JSON.stringify(manifest)), "src/main.js": encode("export {}") };
const assets = { "index.html": encode("<main>Été</main>") };
const archive = { manifest, source, assets };

test("fingerprints bind paths, trees and bytes, independent of key order", () => {
  const { digest } = validateArchive(archive);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(validateArchive({ ...archive, source: Object.fromEntries(Object.entries(source).reverse()) }).digest, digest);
  for (const change of [
    { source: { ...source, "src/other.js": source["src/main.js"] } },
    { assets: { ...assets, "src/main.js": source["src/main.js"] } },
    { assets: { ...assets, "index.html": encode("other") } },
  ]) assert.notEqual(validateArchive({ ...archive, ...change }).digest, digest);
});

test("reject unsafe or ambiguous trees, metadata, secrets and invalid manifests", () => {
  for (const path of [
    "/abs", "C:/file", "../outside", "src/../a", "a//b", "a\\b", ".", "a/./b", "app\u0000",
    "a/.env.local", ".git/config", ".milk/state", "a/.npmrc", "node_modules/lib/index.js",
    "private/data", "secrets.json", "credentials.json", "id_rsa", "auth.pem", "logs.db", "real-data.csv",
    "link.symlink", "archive.zip", "e\u0301.js", "\ud800", "a ", "aux.txt", "data.tar.gz",
  ]) {
    for (const kind of ["source", "assets"] as const) {
      assert.throws(() => validateArchive({ ...archive, [kind]: { ...archive[kind], [path]: encode("x") } }), path);
    }
  }
  for (const entry of [
    { file: { type: "symlink", target: "/etc" } }, { "src": "" }, { "SRC/file": "" },
    { file: "!!!!" }, { file: "Zh==" }, { file: "/w==" }, { file: "AA==" },
    { file: encode("api_key = " + "x".repeat(16)) },
    { file: encode("-----BEGIN PRIVATE KEY-----") },
    { "milk.yaml": encode("app: other\nfrontend: web") },
    { "milk.yaml": encode("app: notes\napp: notes\nfrontend: web") },
  ]) assert.throws(() => validateArchive({ ...archive, source: { ...source, ...entry } }));
  assert.throws(() => validateArchive({ ...archive, assets: { ...assets, "x.js": encode("Bearer " + "a".repeat(24)) } }));
  assert.throws(() => validateArchive({ ...archive, link: "other" }));
  assert.throws(() => validateArchive({ ...archive, preview: true }));
  assert.throws(() => validateArchive({ ...archive, assets: {} }));
});

test("enforce count and decoded per-file and total byte limits", () => {
  const full = Buffer.alloc(MAX_FILE_BYTES, 97).toString("base64");
  const many = Object.fromEntries(Array.from({ length: MAX_FILES }, (_, i) => [String(i), ""]));
  assert.throws(() => validateArchive({ ...archive, source: { ...source, ...many } }));
  assert.throws(() => validateArchive({ ...archive, assets: { ...assets, a: Buffer.alloc(MAX_FILE_BYTES + 1).toString("base64") } }));
  assert.throws(() => validateArchive({ ...archive, source: { ...source, a: full, b: full } }));
  assert.throws(() => validateArchive({ ...archive, assets: { ...assets, a: full, b: full, c: full, d: full } }));
});

test("accept complete static pilots including JS modules, tests, design, and SVG posters", () => {
  const pilots = {
    dossiers: ["milk-ui/record-form.js", "milk-ui/record-form.css", "milk-ui/LICENSE.txt"],
    tresorerie: ["balance.js", "chart.js", "delivery.js"],
    comptoir: ["comparison.js", "comparison.css", "ledger.js", "format.js", "report.js"],
    conges: ["holidays.js"],
    dejeuner: [],
    stock: [],
    pistes: ["bloom.svg", "phase.svg", "resonances.svg"],
    signal: ["chart.js", "measurements.js", "wave.svg"],
    "point-du-matin": ["brief.css", "brief.js", "dawn.svg", "deadlines.js", "triage.css", "triage.js"],
  };
  for (const [slug, extras] of Object.entries(pilots)) {
    const root = "examples/" + slug;
    const tree: Files = {};
    const web: Files = {};
    const paths = ["milk.yaml", "DESIGN.md", "browser.spec.mjs",
      ...(slug === "dossiers" ? ["milk/schema.ts", "milk/seed.json"] : ["milk/schema.yaml"])];
    if (slug === "tresorerie") paths.push("balance.test.mjs", "milk/fixtures.json");
    if (slug === "point-du-matin") paths.push("deadlines.test.mjs");
    for (const path of paths) tree[path] = readFileSync(root + "/" + path).toString("base64");
    for (const path of ["index.html", "app.js", ...(slug === "point-du-matin" ? [] : ["style.css"]), ...extras]) {
      web[path] = readFileSync(root + "/web/" + path).toString("base64");
      tree["web/" + path] = web[path];
    }
    const project = parse(readFileSync(root + "/milk.yaml", "utf8"));
    const { input } = validateArchive({ manifest: project, source: tree, assets: web });
    assert.deepEqual(input.source, tree);
    assert.equal(Object.keys(web).some(path => path.endsWith(".svg")), ["pistes", "signal", "point-du-matin"].includes(slug));
  }
});

test("resolve declared design, schema and synthetic seed from the submitted tree", () => {
  const definition = {
    ...manifest, design: "DESIGN.md", services: { database: { schema: "schema.yaml", seed: "seed.json" } },
  };
  const tree = {
    "milk.yaml": encode(JSON.stringify(definition)), "DESIGN.md": encode("# Notes"),
    "schema.yaml": encode("tables: {notes: {visibility: team, columns: {value: number}}}"),
    "seed.json": encode('{"notes":[{"value":1}]}'),
  };
  const input = { manifest: definition, source: tree, assets };
  assert.deepEqual(validateArchive(input).db?.seed, { notes: [{ value: 1 }] });
  for (const key of Object.keys(tree)) {
    const incomplete: Files = { ...tree };
    delete incomplete[key];
    assert.throws(() => validateArchive({ ...input, source: incomplete }));
  }
  for (const frontend of [".hidden", "src/.env", "dist/../output"]) {
    const hidden = { ...definition, frontend };
    assert.throws(() => validateArchive({
      ...input, manifest: hidden, source: { ...tree, "milk.yaml": encode(JSON.stringify(hidden)) },
    }));
  }
});

test("minified JSX autocomplete is safe while credential assignments fail in either tree", () => {
  const expression = 'autoComplete:e?"new-password":"current-password"';
  for (const kind of ["assets", "source"] as const) {
    function build(js: string) {
      return { ...archive, [kind]: { ...archive[kind], "bundle.js": encode(js) } };
    }
    validateArchive(build(expression));
    for (const key of ["password", "token", "clientSecret", "apiKey", "access_token", "MILK_SECRET"]) {
      const literal = "x".repeat(24);
      assert.throws(() => validateArchive(build('{"' + key + '":"' + literal + '"}')));
      assert.throws(() => validateArchive(build("const " + key + "='" + literal + "'")));
      assert.throws(() => validateArchive(build(key + "=" + literal)));
    }
  }
});
