import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { stringify } from "yaml";
import { definition, reservedNames } from "../../apps/server/src/data/validation.js";
import { validateArchive } from "../../apps/server/src/publisher/archive.js";
import { syncProblem } from "../../packages/cli/src/dev.js";
import { CliError } from "../../packages/cli/src/errors.js";
import { incompatible } from "../../packages/cli/src/explain.js";
import { guide, starter } from "../../packages/cli/src/guide.js";
import { snapshot, types } from "../../packages/cli/src/project.js";
import { ManifestSchema, type DatabaseSchema } from "../../packages/core/src/index.js";

const repository = resolve(".");
const blocks = (text: string, language: string) =>
  [...text.matchAll(new RegExp("```" + language + "\\n([^]*?)```", "g"))].map(match => match[1]);

type Tree = Record<string, string | Buffer>;
function project(t: TestContext, files: Tree, manifest: object = {}) {
  const root = mkdtempSync(join(tmpdir(), "milk-guidance-"));
  t.after(() => { process.chdir(repository); rmSync(root, { recursive: true, force: true }); });
  process.chdir(root);
  const write = (path: string, data: string | Buffer) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  };
  write("milk.yaml", stringify({ app: "essai", frontend: "web", ...manifest }));
  write("web/index.html", "<!doctype html><title>Essai</title>");
  for (const [path, data] of Object.entries(files)) write(path, data);
  return write;
}
function problem(work: () => unknown) {
  try {
    work();
  } catch (error) {
    assert.ok(error instanceof CliError, String(error));
    return error.code + " " + error.message;
  }
  assert.fail("Expected an error");
}
const withTables = { services: { database: { schema: "milk/schema.yaml", seed: "milk/seed.json" } } };

test("schema and seed mistakes name the field and the correction", t => {
  const write = project(t, { "milk/seed.json": "{}" }, withTables);
  const schema = (columns: object, visibility = "team") => {
    write("milk/schema.yaml", stringify({ tables: { notes: { visibility, columns } } }));
    return problem(types);
  };
  assert.match(schema({ jour: "date" }), /notes\.jour .*"date".*text, number, boolean or json/);
  assert.match(schema({ "échéance": "text" }), /notes\.échéance .*invalid name.*echeance/);
  assert.match(schema({ id: "text" }), /Remove notes\.id/);
  assert.match(schema({ texte: "text" }, "private"), /visibility "private".*personal.*team/);
  assert.match(schema({ a: "int", b: "date", c: "bool", d: "uuid" }), /notes\.a .*notes\.b .*notes\.c .*1 more/);
  write("milk/schema.yaml", "tables:\n  notes:\n  visibility: team\n    columns: {}\n");
  assert.match(problem(types), /INVALID_YAML milk\/schema\.yaml: .*line \d/);

  // Exactly the names the data service reserves.
  for (const name of [...reservedNames, "titre", "position", "oids"]) {
    const value = { tables: { notes: { visibility: "team", columns: { [name]: "text" } } } };
    write("milk/schema.yaml", stringify(value));
    let accepted = true;
    try { definition(value); } catch { accepted = false; }
    if (accepted) types();
    else assert.match(problem(types), new RegExp("INVALID_SCHEMA .*" + name + ".*reserved"));
  }
  write("milk/schema.yaml", stringify({ tables: { notes: { visibility: "team", columns: { texte: "text" } } } }));
  for (const [seed, message] of [
    [{ note: [] }, /unknown table note\. Declared tables: notes/],
    [{ notes: [{ texte: "a" }, { titre: "b" }] }, /notes\[1\] has an unknown column titre/],
    [{ notes: [{ texte: 3 }] }, /notes\[0\]\.texte is a number.*text or null/],
    [{ notes: [{ texte: "a", id: "1" }] }, /Remove id/],
  ] as const) {
    write("milk/seed.json", JSON.stringify(seed));
    assert.match(problem(types), message);
    assert.match(problem(snapshot), message);
  }
  write("milk/seed.json", '{"notes":[{"texte":"a"},]}');
  assert.match(problem(types), /INVALID_SEED milk\/seed\.json is not valid JSON/);
});

test("an incompatible revision lists what changed in the published schema", () => {
  const stored = (schema?: DatabaseSchema) => ({
    manifest: ManifestSchema.parse({ app: "essai", frontend: "web", ...(schema && { services: { database: { schema: "s.yaml" } } }) }),
    source: schema ? { "s.yaml": Buffer.from(stringify(schema)).toString("base64") } : {} as Record<string, string>,
  });
  const live = stored({ tables: { notes: { visibility: "team", columns: { texte: "text", lu: "boolean" } }, votes: { visibility: "team", columns: {} } } });
  const message = incompatible(live, stored({ tables: { notes: { visibility: "personal", columns: { texte: "number" } } } }));
  for (const part of ["notes changed from team to personal", "notes.texte changed from text to number", "notes.lu was removed", "table votes was removed"]) {
    assert.ok(message.includes(part), part);
  }
  assert.match(incompatible(live, stored()), /table notes was removed/);
});

test("names and bytes that pass locally also pass the publisher", t => {
  const accented = "é".normalize("NFD");
  project(t, {
    "web/tokens.css": ":root{}", "web/secrets.json": "{}", "web/private/a.txt": "a", "web/.DS_Store": "a",
    "web/dump.sql": "select 1", "web/settings.local.json": "{}", ["web/" + accented + ".svg"]: "<svg/>",
    "web/index.html": '<!doctype html><link rel="stylesheet" href="./tokens.css"><img src="./é.svg">',
    "src/main.js": "export {}", "src/credentials-help.md": "aide", "docs/a.md": "a", "eslint.config.js": "export default []",
  });
  const { payload, excluded, notIncluded, warnings } = snapshot();
  validateArchive(payload);
  assert.deepEqual(excluded, ["src/credentials-help.md", "web/dump.sql", "web/private", "web/secrets.json", "web/settings.local.json", "web/tokens.css"]);
  assert.deepEqual(notIncluded, ["docs"]);
  assert.ok(Object.hasOwn(payload.assets, "é.svg") && Object.hasOwn(payload.source, "eslint.config.js"));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /tokens\.css.*theme\.css/);
  assert.match(problem(() => snapshot(["web/tokens.css"])), /UNSAFE_PATH .*tokens\.css/);
  assert.ok(Object.hasOwn(snapshot(["./src"]).payload.source, "src/main.js"));
});

test("two spellings of one accented name are refused instead of dropping a file", t => {
  const write = project(t, { "web/index.html": "<!doctype html>", "web/é.svg": "<svg/>" });
  write("web/" + "é".normalize("NFD") + ".svg", "<svg><g/></svg>");
  // Some file systems only hold one of them.
  if (readdirSync("web").length < 3) return t.skip("normalizing file system");
  assert.match(problem(snapshot), /UNSAFE_PATH .*accents.*Rename one/);
});

test("the local server's report survives other output", () => {
  const line = JSON.stringify({ code: "INVALID_DATA", message: "Row 2" });
  assert.deepEqual(syncProblem("warning\n" + line + "\n{broken\n{}\n"), { code: "INVALID_DATA", message: "Row 2" });
  assert.equal(syncProblem("{broken"), undefined);
});

test("explained limits, encodings and credential lines", t => {
  const write = project(t, { "web/index.html": Buffer.from("<title>\xe9t\xe9</title>", "latin1") });
  assert.match(problem(snapshot), /NOT_UTF8 web\/index\.html.*iconv/);
  write("web/index.html", "<!doctype html>");
  write("src/form.ts", 'export const a = 1;\nexport const form = { password: "synthetic-value" };\n');
  const secret = problem(snapshot);
  assert.match(secret, /SECRET .*src\/form\.ts:2\./);
  assert.ok(!secret.includes("synthetic-value"));
  rmSync("src/form.ts");
  for (let i = 0; i < 1001; i++) write("web/lots/" + i + ".json", "1");
  assert.match(problem(snapshot), /LIMIT .*web\/.*1,000 files.*lots\//);
});

test("a page that cannot work in the player is reported before publishing", t => {
  const write = project(t, {}, withTables);
  write("milk/schema.yaml", stringify({ tables: { notes: { visibility: "team", columns: { texte: "text" } } } }));
  write("milk/seed.json", "{}");
  write("web/index.html", `<!doctype html>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
<!-- <script src="https://ignored.example.org/a.js"></script> -->
<script type="importmap">{"imports":{"preact":"https://esm.sh/preact"}}</script>
<script type="module" src="/assets/index.js"></script>
<script type="module" src="./App.js"></script>
<a href="aide.html">Aide</a> <a href="#notes">Notes</a>`);
  write("web/app.js", `// localStorage.getItem("commentaire")
const saved = localStorage.getItem("a");
if (confirm("Supprimer ?")) save();
form.addEventListener("submit", save);
window.open("https://example.org");
fetch("./stock.xlsx"); fetch("./tarifs.csv"); fetch("https://api.example.org/v1"); const Aide = lazy(() => import("./aide.js"));
link.download = "a.csv"; navigator.clipboard.writeText("a"); location.reload();`);
  write("web/stock.xlsx", "a;b");
  write("web/tarifs.csv", "a;b");
  write("web/aide.js", "export default 1");
  write("web/LICENSE.txt", "unused");
  const { warnings } = snapshot();
  const has = (pattern: RegExp) => assert.ok(warnings.some(warning => pattern.test(warning)), String(pattern) + "\n" + warnings.join("\n"));
  has(/\/assets\/index\.js.*base: "\.\/"/);
  has(/blocked in the player: .*esm\.sh.*fonts\.googleapis/);
  has(/App\.js \(the file is named app\.js\)/);
  has(/does not load the SDK/);
  // Neither a comment nor another page loads it for index.html.
  const page = readFileSync("web/index.html", "utf8");
  write("web/index.html", page + '\n<!-- <script src="/sdk.js"></script> -->');
  write("web/aide.html", '<script src="/sdk.js"></script>');
  assert.ok(snapshot().warnings.some(warning => /does not load the SDK/.test(warning)));
  write("web/index.html", page);
  rmSync("web/aide.html");
  has(/404 [^.]*: stock\.xlsx\. It serves/);
  has(/storage .*web\/app\.js:2\./);
  has(/confirm .*web\/app\.js:3\./);
  has(/form submission .*web\/app\.js:4\./);
  has(/New windows .*web\/app\.js:5\./);
  has(/fetch .*web\/app\.js:6\./);
  has(/five minutes .*web\/app\.js:6\./);
  has(/Downloads .*web\/app\.js:7\./);
  has(/clipboard .*web\/app\.js:7\./);
  has(/reloading .*web\/app\.js:7\./);
  has(/Leaving the page .*web\/index\.html:7\./);
  assert.ok(!warnings.some(warning => /ignored|LICENSE|#notes/.test(warning)));

  write("web/index.html", '<!doctype html><script src="/sdk.js"></script><script type="module" src="./app.js?v=2"></script>');
  write("web/app.js", 'import { ask as confirm } from "./ask.js"\nif (await confirm("a")) dialog.showModal();\nconst note = "Voir https://example.org";');
  write("web/ask.js", "export const ask = async () => true");
  assert.deepEqual(snapshot().warnings, []);
});

test("every bundled example, starter and documented snippet is free of warnings", t => {
  for (const slug of ["conges", "dejeuner", "stock", "pistes", "signal", "point-du-matin", "comptoir", "tresorerie", "dossiers"]) {
    process.chdir(join(repository, "examples", slug));
    const { warnings, excluded, notIncluded } = snapshot();
    assert.deepEqual({ warnings, excluded, notIncluded }, { warnings: [], excluded: [], notIncluded: [] }, slug);
  }
  process.chdir(repository);
  const skill = readFileSync("skills/milk/SKILL.md", "utf8");
  const [manifest, schema] = blocks(skill, "yaml");
  const [page] = blocks(skill, "html");
  const write = project(t, { "milk.yaml": manifest, "milk/schema.yaml": schema, "web/index.html": page });
  assert.deepEqual(snapshot().warnings, []);
  write("web/index.html", starter("carnet"));
  assert.deepEqual(snapshot().warnings, []);

  const [guideManifest, guideSchema] = blocks(guide, "yaml");
  write("milk.yaml", guideManifest);
  write("milk/schema.yaml", guideSchema);
  write("milk/seed.json", /`(\{"taches":.*?\})`/.exec(guide)![1]);
  assert.deepEqual(snapshot().warnings, []);
  types();
});
