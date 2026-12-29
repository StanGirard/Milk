import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "yaml";
import { applySchemaChange } from "../../apps/server/src/publisher/schema-change.js";
import { type Files, type Manifest } from "../../packages/core/src/index.js";
import { SchemaChangeSchema } from "../../packages/core/src/schema-change.js";
import { schemaModule } from "../../packages/core/src/schema-module.js";
import { database } from "../../apps/server/src/publisher/archive.js";
import { fixture } from "./fixture.js";

const encode = (text: string) => Buffer.from(text).toString("base64");
const decode = (file: string) => Buffer.from(file, "base64").toString("utf8");
const orders = {
  type: "createTable", table: "commandes", visibility: "team", examples: true,
  columns: { libelle: "text", ttc: "number", payee: "boolean", produit: "json" },
} as const;
const city = { type: "addColumns", table: "commandes", columns: { ville: "text" } } as const;

test("literal model modules preserve comments through additions and cannot execute code", () => {
  for (const ext of ["js", "ts"]) {
    const schema = "milk/schema." + ext;
    const manifest = { app: "atelier", frontend: "web", services: { database: { schema } } };
    const original = "// Modèle de l’atelier\nexport default { tables: { /* notes */ } }" + (ext === "ts" ? " as const" : "") + ";";
    const source = { "milk.yaml": encode(JSON.stringify(manifest)), [schema]: encode(original) };
    applySchemaChange({ ...orders, examples: false }, source, manifest);
    applySchemaChange(city, source, manifest);
    const actual = database(manifest, source);
    assert.deepEqual(actual?.schema.tables.commandes.columns, { ...orders.columns, ville: "text" });
    assert.match(decode(source[schema]), /\/\* notes \*\//);
    assert.match(decode(source[schema]), /^\/\/ Modèle/);
    assert.throws(() => schemaModule("web/schema." + ext, original, "web"), /outside/);
    for (const invalid of ["{ tables: read() }", "{ get tables() { throw 1 } }", "{ tables: {}, tables: {} }",
      "{ ...tables }", "{ [key]: {} }", "{ tables: {} }; throw 1", "{ tables: {} }; import 'module'"]) {
      assert.throws(() => schemaModule(schema, "\nexport default " + invalid), /:2/);
    }
    assert.equal(schemaModule(schema, "tables: {}"), undefined);
  }
});

test("the schema editor rejects destructive updates, ambiguous names and custom seed payloads", () => {
  for (const change of [
    { ...orders, columns: {} }, { ...orders, rows: [{ ttc: 10 }] }, { ...city, visibility: "report" },
    { ...orders, visibility: "public" }, { ...orders, type: "dropTable" }, { ...orders, table: "order" },
    { ...orders, table: "a".repeat(64) }, { ...orders, columns: { payee: "date" } },
    { ...orders, columns: JSON.parse('{"__proto__":"text","valeur":"number"}') },
    ...["id", "user_id", "created_at", "constructor", "ctid", "limit", "rpc", "État"].map(key =>
      ({ ...city, columns: { [key]: "number" } })),
  ]) assert.equal(SchemaChangeSchema.safeParse(change).success, false);
  assert.deepEqual(SchemaChangeSchema.parse(orders), orders);
  assert.deepEqual(SchemaChangeSchema.parse(city), city);
});

test("schema edits preserve custom paths, YAML comments, old seed values and unrelated files", () => {
  const manifest: Manifest = { app: "source", frontend: "web",
    services: { database: { schema: "custom/tables.yml", seed: "example.json" }, email: true } };
  const old = { objets: [{ nom: "Chaise de test" }] };
  const source: Files = {
    "milk.yaml": encode("# Garder cette ligne\n" + JSON.stringify(manifest)),
    "example.json": encode(JSON.stringify(old)), "web/index.html": encode("<main>Exemple</main>"),
    "custom/tables.yml": encode("tables:\n  objets:\n    visibility: team\n    columns:\n      nom: text # prénom fictif\n"),
  };
  const config = source["milk.yaml"];
  const next = applySchemaChange(orders, source, manifest);
  assert.deepEqual(next, manifest);
  applySchemaChange(city, source, next);
  assert.equal(source["milk.yaml"], config);
  assert.match(decode(source["custom/tables.yml"]), /# prénom fictif/);
  const schema = parse(decode(source["custom/tables.yml"]));
  assert.equal(schema.tables.objets.columns.nom, "text");
  assert.deepEqual(schema.tables.commandes.columns, { ...orders.columns, ville: "text" });
  const seed = JSON.parse(decode(source["example.json"]));
  assert.deepEqual(seed.objets, old.objets);
  assert.equal(seed.commandes.length, 3);
  assert.equal(source["web/index.html"], encode("<main>Exemple</main>"));
  const bare = { app: "source", frontend: "web" };
  for (const file of ["milk/schema.yaml", "milk/seed.json"]) {
    const existing = { "milk.yaml": encode(JSON.stringify(bare)), [file]: encode("kept") };
    assert.throws(() => applySchemaChange(orders, existing, bare));
    assert.deepEqual(existing, { "milk.yaml": encode(JSON.stringify(bare)), [file]: encode("kept") });
  }
});

test("the editor keeps database files out of the frontend and never replaces an existing sample", () => {
  const manifest = { app: "source", frontend: "milk/" };
  const source: Files = { "milk.yaml": encode(JSON.stringify(manifest)), "milk/index.html": encode("OK") };
  const result = applySchemaChange(orders, source, manifest);
  assert.deepEqual(result.services?.database, { schema: "database/schema.yaml", seed: "database/seed.json" });
  assert.match(decode(source["database/schema.yaml"]), /^tables:\n  commandes:\n/);
  assert.equal(source["milk/index.html"], encode("OK"));
  const custom = { app: "source", frontend: "web",
    services: { database: { schema: "tables.json", seed: "exemples.json" } } };
  const files: Files = {
    "milk.yaml": encode(JSON.stringify(custom)), "tables.json": encode('{"tables":{}}'),
    "exemples.json": encode('{"commandes":[{"ttc":17}]}'),
  };
  const before = { ...files };
  assert.throws(() => applySchemaChange(orders, files, custom));
  assert.deepEqual(files, before);
  applySchemaChange({ ...orders, examples: false }, files, custom);
  assert.equal(files["exemples.json"], before["exemples.json"]);
  assert.deepEqual(JSON.parse(decode(files["tables.json"])).tables.commandes.columns, orders.columns);
  const overflow = Object.fromEntries(Array.from({ length: 1594 }, (_, n) => ["c" + n, "number" as const]));
  const copy = { ...files };
  assert.throws(() => applySchemaChange({ ...city, columns: overflow }, files, custom));
  assert.deepEqual(copy, files);
});

test("editor creates first database, adds columns to one draft and preserves production rows after activation", async t => {
  const { owner, invite } = await fixture(t);
  const admin = owner.request;
  const editor = await invite("editor");
  const viewer = await invite("viewer");
  const root = "apps/ventes/";
  const manifest = { app: "ventes", frontend: "web" };
  const html = encode("<!doctype html><html lang='fr'><title>Commandes</title><body>Commandes</body></html>");
  const initial = await admin("deploy", "POST", { manifest, source: {
    "milk.yaml": encode("# En-tête\napp: ventes\nfrontend: web\n"), "web/index.html": html,
  }, assets: { "index.html": html } });
  await admin(root + "members/" + editor.id, "PUT", { role: "editor" });
  await admin(root + "members/" + viewer.id, "PUT", { role: "viewer" });
  const input = { revisionId: initial.revisionId, version: 1, schemaChange: orders };
  await viewer.request(root + "drafts", "POST", input, 403);
  const first = await editor.request(root + "drafts", "POST", input);
  const other = await admin(root + "drafts", "POST", { ...input, schemaChange: { ...orders, table: "archives" } });
  const draft = (schemaChange: object, status = 200) =>
    editor.request(root + "drafts", "POST", { revisionId: first.revisionId, version: 1, schemaChange }, status);
  await draft({ ...orders, table: "select" }, 400);
  await draft(orders, 409);
  await draft({ ...city, columns: { ttc: "text" } }, 409);
  await draft({ ...city, table: "archives" }, 409);
  assert.equal((await admin(root + "schema")).schema, null);
  const samples = await editor.request(root + "data/commandes?revisionId=" + first.revisionId);
  assert.deepEqual(samples.rows.map((row: { ttc: number }) => row.ttc).sort(), [10, 20, 30]);
  const inspect = (id: string) => admin(root + "review/" + id);
  const edit = await draft(city);
  assert.equal((await inspect(edit.revisionId)).schema.tables.commandes.columns.ville, "text");
  assert.equal((await inspect(other.revisionId)).schema.tables.commandes, undefined);
  assert.equal((await inspect(first.revisionId)).schema.tables.commandes.columns.ville, undefined);
  const source = (await editor.request(root + "checkout/" + edit.revisionId)).source;
  assert.equal(source["web/index.html"], html);
  assert.match(decode(source["milk.yaml"]), /# En-tête/);
  const path = "revisions/" + edit.revisionId + "/promote";
  await editor.request(path, "POST", { version: 1 }, 403);
  await admin(path, "POST", { version: 1 });
  await draft(city, 409);
  const active = async () => (await admin(root + "data/commandes")).rows;
  assert.deepEqual(await active(), [], "the preview seed is never copied into production");
  const live = await admin(root + "runtime", "POST", {
    revisionId: edit.revisionId, request: { id: "data", op: "db.query", args: {
      action: "insert", table: "commandes", values: { libelle: "Test", ttc: 7, ville: "Tours" },
    } },
  });
  assert.equal(live.ok, true, live.error?.code);
  const next = await editor.request(root + "drafts", "POST", { revisionId: edit.revisionId, version: 2,
    schemaChange: { ...city, columns: { remise: "number" } } });
  assert.equal((await active())[0].remise, undefined);
  await admin("revisions/" + next.revisionId + "/promote", "POST", { version: 2 });
  const rows = await active();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].remise, null);
  assert.equal(rows[0].ttc, 7);
  assert.equal(rows[0].ville, "Tours");
});
