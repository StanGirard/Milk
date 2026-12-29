import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readHead } from "../../apps/server/src/runtime/link-preview.js";
import { fixture, project, random } from "./fixture.js";

test("only bounded, local social artwork and head metadata are considered", () => {
  const local = readHead(`<head><title>Café &amp; thé</title>
    <meta property='og:image' content='/cards/fiche.webp'><meta name="theme-color" content="#12aB44">
    <meta name='description' content='  Mon espace   de travail '></head>
    <body><meta property="og:title" content="Secret"></body>`, "Fallback");
  assert.deepEqual(local, {
    title: "Café & thé", description: "Mon espace de travail", path: "cards/fiche.webp", color: "#12aB44",
  });
  for (const address of ["https://example.org/a.png", "//example.org/a.png", "assets/../a.png", "data:image/png;base64,test",
    "cards/%2e/file.png", "./.milk/key.png", "a.png?query", "x.svg", "x.png#fragment", "a\\b.png"]) {
    assert.equal(readHead(`<meta property="og:image" content="${address}">`, "Fallback").path, undefined, address);
  }
  const head = readHead(`<script>var x='<meta name="description" content="Internal">'</script>
    <title>${"𝄞".repeat(220)}</title><meta name="theme-color" content="url(http://example.org)">`, "Name");
  assert.equal(Array.from(head.title).length, 110);
  assert.equal(head.description, "");
  assert.equal(head.color, undefined);
});

test("sharing follows the public release, never a draft, locked session or revoked grant", async t => {
  const { app, owner: { request } } = await fixture(t);
  const cwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "milk-link-"));
  const shell = readFileSync("apps/control/index.html", "utf8");
  mkdirSync(join(root, "dist/web"), { recursive: true });
  writeFileSync(join(root, "dist/web/index.html"), shell);
  process.chdir(root);
  t.after(() => { process.chdir(cwd); rmSync(root, { recursive: true, force: true }); });
  const origin = "https://milk.example";
  const url = origin + "/apps/notes";
  const path = "apps/notes/public-access";
  const range = { "User-Agent": "Slackbot-LinkExpanding 1.0", "Range": "bytes=0-32768" };
  const page = async (target = url, cookie = "") => {
    const res = await app.request(target, { headers: { ...range, cookie } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("cache-control")!, /no-store/);
    const html = await res.text();
    assert.doesNotMatch(html, /Une brique|preview\.jpg|Créez vos outils|Créez un planning/);
    assert.equal(html.match(/property="og:title"/g)?.length, 1);
    assert.equal(html.match(/<title>/g)?.length, 1);
    assert.ok(html.indexOf('property="og:title"') < 2048);
    assert.ok(html.includes('id="root"'));
    return html;
  };
  const imageURL = (body: string) => {
    const image = body.match(/property="og:image" content="([^"]+)"/)?.[1];
    assert.match(image ?? "", /^https:\/\/milk\.example\/share\/notes\/[a-f0-9]{32}\.png$/);
    return image!;
  };
  const input = project("notes");
  const asset = input.assets["milk-cover.png"];
  const encode = (html: string) => Buffer.from(html).toString("base64");
  const first = { ...input, assets: {
    "index.html": encode(`<head><title>Premier titre</title>
      <meta property="og:title" content="Dossiers &amp; suivi">
      <meta name="description" content="Mensuel &quot;&gt;&lt;script&gt;équipe&lt;/script&gt;">
      <meta property="og:image" content="./assets/site.png"></head>`),
    "assets/site.png": asset,
  } };
  const { revisionId } = await request("deploy", "POST", first);
  const secret = random();
  const cardPath = origin + "/api/public/notes/card";
  const locked = await page();
  assert.equal((await app.request(cardPath)).status, 404);
  assert.doesNotMatch(locked, /Dossiers|Mensuel|og:image|twitter:image/);
  assert.equal(await page(origin + "/apps/unknown"), locked.replaceAll("notes", "unknown"));
  const share = { version: 1, revisionId, shareId: null, fields: {} };
  const { shareId } = await request(path, "PUT", share);
  const publicHTML = await page(url + "/?private=ignored");
  assert.match(publicHTML, /<title>Dossiers &amp; suivi<\/title>/);
  assert.match(publicHTML, /name="twitter:title" content="Dossiers &amp; suivi"/);
  assert.ok(publicHTML.includes('property="og:url" content="' + url + '"'));
  assert.ok(publicHTML.includes('Mensuel &quot;&gt;&lt;script&gt;équipe&lt;/script&gt;'));
  for (const hidden of ["ignored", "Premier titre", "<script>équipe", revisionId, shareId]) assert.ok(!publicHTML.includes(hidden));
  const image = imageURL(publicHTML);
  const preview = await (await app.request(cardPath)).json();
  assert.equal(preview.title, "Dossiers & suivi");
  assert.equal(preview.artwork, "custom");
  assert.equal(preview.version, 1);
  assert.equal(image, origin + "/share/notes/" + preview.file);
  const bytes = await app.request(image);
  assert.equal(bytes.status, 200);
  assert.match(bytes.headers.get("cache-control")!, /no-store/);
  assert.equal(bytes.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), Buffer.from(asset, "base64"));
  assert.equal((await app.request(image.replace(".png", ".webp"))).status, 404);
  const next = { ...input, assets: {
    "index.html": encode("<title>Suivi équipe</title>"),
    "milk-share.png": encode("invalid"),
  }, version: 1 };
  const draft = await request("deploy", "POST", { ...next, mode: "draft" });
  assert.equal(await page(url + "/preview/" + draft.revisionId), locked);
  assert.equal(await page(), publicHTML);
  const release = await request("deploy", "POST", { ...next, mode: "publish" });
  assert.equal((await app.request(image)).status, 404);
  const live = await page();
  assert.match(live, /<title>Suivi équipe<\/title>/);
  const newImage = imageURL(live);
  assert.notEqual(newImage, image);
  const illustrations = await Promise.all([app.request(newImage), app.request(newImage)]);
  const [a, b] = await Promise.all(illustrations.map(async result => Buffer.from(await result.arrayBuffer())));
  assert.equal(a.toString("hex", 0, 8), "89504e470d0a1a0a");
  assert.deepEqual([a.readUInt32BE(16), a.readUInt32BE(20)], [1200, 630]);
  assert.deepEqual(a, b);
  const protectedGrant = await request(path, "PUT", { version: 2, revisionId: release.revisionId, shareId, fields: {}, password: secret });
  const unlocked = await app.request(origin + "/api/public/notes/unlock", { method: "POST",
    headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ password: secret }) });
  assert.equal(unlocked.status, 200);
  const cookie = unlocked.headers.getSetCookie()[0].split(";")[0];
  assert.equal(await page(url, cookie), locked);
  assert.equal((await app.request(cardPath, { headers: { cookie } })).status, 404);
  assert.equal((await app.request(newImage, { headers: { cookie } })).status, 404);
  await request(path, "PUT", { version: 2, revisionId: release.revisionId, shareId: protectedGrant.shareId, fields: null });
  assert.equal(await page(), locked);
  assert.equal((await app.request(newImage)).status, 404);
  assert.match(await (await app.request(origin + "/")).text(), /preview\.jpg/);
});
