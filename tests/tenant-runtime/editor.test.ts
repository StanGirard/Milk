import assert from "node:assert/strict";
import { test } from "node:test";
import { ManifestSchema, routes, type AppImport } from "../../packages/core/src/index.js";
import { prepareDraft } from "../../apps/server/src/publisher/drafts.js";
import { exchangeLayout } from "../../apps/server/src/publisher/cards.js";
import { fixture, project } from "./fixture.js";

const encode = (data: string) => Buffer.from(data).toString("base64");
const decode = (file: string) => Buffer.from(file, "base64").toString("utf8");
const page = '<!doctype html><html lang="fr"><head><script src="/sdk.js"></script><script type="module" src="./edit.js"></script></head>' +
  '<body><main><!-- </main> --><h1>Équipe</h1></main></body></html>';

function example() {
  const bundle = project("atelier");
  const extra = { "index.html": encode(page), "edit.js": encode("document.title = 'Avant';") };
  return {
    ...bundle, manifest: ManifestSchema.parse(bundle.manifest), assets: { ...bundle.assets, ...extra, "extra.js": encode("/* build */") },
    source: { ...bundle.source, "web/index.html": extra["index.html"], "web/edit.js": extra["edit.js"],
      "web/milk-cover.png": bundle.assets["milk-cover.png"], "web/extra.js": encode("/* source */"), "notes.txt": encode("Texte") },
  };
}

test("browser edits preserve source and served bytes, analyze drafts and keep the live project unchanged", async t => {
  const { app, owner, invite, pool } = await fixture(t);
  const editor = await invite("editor");
  const viewer = await invite("viewer");
  const base = example();
  const live = await owner.request("deploy", "POST", base);
  const root = "apps/atelier/";
  await owner.request(root + "members/" + editor.id, "PUT", { role: "editor" });
  await owner.request(root + "members/" + viewer.id, "PUT", { role: "viewer" });
  const path = root + "editor/" + live.revisionId;
  const edit = (files: Record<string, string>, status = 200, revisionId = live.revisionId) =>
    editor.request(root + "edits", "POST", { files, revisionId, version: 1 }, status);
  const current = routes.editor.output.parse(await editor.request(path));
  assert.equal(current.direct, true);
  assert.deepEqual(current.editable, ["milk.yaml", "milk/fixtures.json", "schema.yaml", "web/edit.js", "web/index.html"]);
  await viewer.request(path, "GET", undefined, 403);
  await viewer.request(root + "edits", "POST", { files: { "web/index.html": encode(page) }, version: 1, revisionId: live.revisionId }, 403);
  const { token } = await owner.request("tokens", "POST", { name: "test" });
  const response = await app.request("https://milk.example/api/" + path, { headers: { authorization: "Bearer " + token } });
  assert.equal(response.status, 403);
  for (const file of ["unknown.js", "web/extra.js", "web/milk-cover.png", "notes.txt"]) {
    assert.equal((await edit({ [file]: encode("test") }, 400)).error.code, "INVALID_EDIT");
  }
  for (const content of ["[invalid", "app: autre\nfrontend: web", "app: atelier\nfrontend: another"]) {
    assert.equal((await edit({ "milk.yaml": encode(content) }, 400)).error.code, "INVALID_MANIFEST");
  }
  await edit({}, 400);
  assert.equal((await edit({ "web/edit.js": encode('const password = "synthetic-only";') }, 400)).error.code, "INVALID_ARCHIVE");
  const blocked = await edit({ "web/edit.js": encode("const result = ;") });
  assert.equal(blocked.preview, true);
  assert.ok(blocked.diagnostics.some((item: { code: string }) => item.code === "JS_SYNTAX"));
  const broken = await owner.request(root + "review/" + blocked.revisionId);
  assert.equal(broken.canPublish, false);
  const html = encode(page.replace("Équipe", "Après 🪴") + "<!--" + "z".repeat(90_000) + "-->");
  const js = encode("document.title = 'Après';");
  const patch = { "web/index.html": html, "web/edit.js": js, "milk.yaml": encode(JSON.stringify({ ...base.manifest, name: "Équipe" })) };
  const draft = await edit(patch, 200, blocked.revisionId);
  assert.equal(draft.preview, true);
  const stored = await pool.query("select source, assets from milk.revisions where id=$1", [draft.revisionId]);
  assert.deepEqual(stored.rows[0].assets, { ...base.assets, "index.html": html, "edit.js": js });
  assert.deepEqual(stored.rows[0].source, { ...base.source, ...patch });
  assert.deepEqual((await editor.request(path)).source, base.source);
  await owner.request("revisions/" + draft.revisionId + "/promote", "POST", { version: 1 });
  await edit(patch, 409);
  await editor.request(path, "GET", undefined, 409);
  assert.equal((await editor.request(root + "editor/" + draft.revisionId)).manifest.name, "Équipe");
});

test("compiled projects only allow declared configuration edits, including before the first release", async t => {
  const { owner } = await fixture(t);
  const bundle = example();
  bundle.assets["index.html"] = encode("<!doctype html><title>Build</title><script src='/sdk.js'></script>");
  const draft = await owner.request("deploy", "POST", { ...bundle, mode: "draft" });
  const path = "apps/atelier/";
  const request = (files: object, status = 200) =>
    owner.request(path + "edits", "POST", { version: 0, revisionId: draft.revisionId, files }, status);
  const current = await owner.request(path + "editor/" + draft.revisionId);
  assert.equal(current.direct, false);
  assert.deepEqual(current.editable, ["milk.yaml", "milk/fixtures.json", "schema.yaml"]);
  const layout = await owner.request(path + "exchange-layout/" + draft.revisionId);
  assert.deepEqual(layout, { direct: false, cards: [] });
  await request({ "web/edit.js": encode("") }, 400);
  await request({ "web/index.html": encode("<h1>Test</h1>") }, 400);
  const next = await request({ "milk.yaml": encode(JSON.stringify({ ...bundle.manifest, name: "Rédaction" })) });
  assert.equal(next.version, 0);
  assert.equal(next.preview, true);
  const edited = await owner.request(path + "editor/" + next.revisionId);
  assert.equal(edited.manifest.name, "Rédaction");
  assert.equal(edited.source["web/index.html"], bundle.source["web/index.html"]);
});

test("a generated card can be renamed, removed or preserved without replacing custom markup", () => {
  const root = { ...example(), appId: "test" };
  const definition: AppImport = { source: "provider", contract: "097c5d32-89ce-4aeb-98b2-217b63e94600",
    interactive: true, scheduled: false, type: "metric", operation: "orders" };
  const title = 'Encaissements & frais <exemple> "brut"';
  const base = { version: 1, revisionId: "initial" };
  const initial = { name: "ventes", definition, sample: { value: 0 }, card: title };
  const first = { ...prepareDraft(structuredClone(root), { ...base, importAction: initial }), appId: "test" };
  assert.deepEqual(exchangeLayout(first), { direct: true, cards: [{ name: "ventes", label: title }] });
  const code = decode(first.assets["index.html"]);
  assert.ok(code.includes("&amp; frais &lt;exemple&gt; &quot;brut&quot;"));
  assert.ok(code.indexOf("<milk-exchange") > code.indexOf("</h1>"));
  assert.ok(code.indexOf("</milk-exchange>") < code.lastIndexOf("</main>"));
  assert.ok(!code.includes(definition.contract));
  assert.deepEqual(JSON.parse(decode(first.source["milk/fixtures.json"])), {
    directory: { lookup: { total: 42 } }, $apps: { ventes: { value: 0 } },
  });
  const second = { ...prepareDraft(structuredClone(first), { ...base, importAction: { ...initial, card: "Ventes" } }), appId: "test" };
  assert.deepEqual(exchangeLayout(second).cards, [{ name: "ventes", label: "Ventes" }]);
  const euros = { ...prepareDraft(structuredClone(first), { ...base, importAction: { ...initial, format: "cents" } }), appId: "test" };
  assert.deepEqual(exchangeLayout(euros).cards, [{ name: "ventes", label: title, format: "cents" }]);
  assert.match(decode(euros.assets["index.html"]), /format\(result\.value \/ 100\)/);
  assert.deepEqual(prepareDraft(euros, { ...base, importAction: initial }).assets, first.assets);
  const remove = { ...base, importAction: { name: "ventes", definition: null } };
  const clean = prepareDraft(second, remove);
  assert.equal(decode(clean.source["web/index.html"]).replace("\n</main>", "</main>"), page);
  assert.equal(clean.source["web/index.html"], clean.assets["index.html"]);
  assert.equal(clean.manifest.services?.imports, undefined);
  const custom = encode(code.replace("Actualiser", "Recharger"));
  first.assets["index.html"] = first.source["web/index.html"] = custom;
  assert.throws(() => prepareDraft(first, remove));
  assert.equal(first.source["web/index.html"], custom);
  const compiled = structuredClone(root);
  compiled.assets["index.html"] = encode("compiled");
  assert.throws(() => prepareDraft(compiled, { ...base, importAction: initial }));
  assert.throws(() => prepareDraft(structuredClone(root), { ...base, importAction: { ...initial, definition: { ...definition,
    interactive: false, scheduled: true } } }));
});
