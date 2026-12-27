import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { cover } from "../../apps/server/src/publisher/cover.ts";
import { routes } from "../../packages/core/src/index.ts";
import { project, publisher } from "./cover-fixture.mjs";

// 4 × 3 solid-color canvas exports.
const png = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAAAIklEQVR4AWTIoQ0AAAwCwYbxukf39zVgCXzy5vC39DFRgQAAAP//LT/y5AAAAAZJREFUAwDEtgqnPMNOXAAAAABJRU5ErkJggg==";
function riff(...chunks) {
  const data = Buffer.concat([Buffer.from("RIFF    WEBP"), ...chunks]);
  data.writeUInt32LE(data.length - 8, 4);
  return data.toString("base64");
}
const lossless = Buffer.from("VlA4TBEAAAAvA4AAAAfQsupXqf+BiOh/AAA=", "base64");
const webp = riff(lossless);
const lossy = Buffer.from("VlA4IC4AAADQAQCdASoEAAMAAUAmJaACdLoB+AADsAD+3tY/8pV4LG7mf/uDj2Dj2Dj90wAA", "base64");

test("only bounded, static containers with matching signatures and dimensions qualify", () => {
  const extended = Buffer.from("565038580a00000000000000030000020000", "hex");
  assert.equal(cover({ png, webp }).mime, "image/png");
  for (const image of [webp, riff(lossy), riff(extended, lossless)]) {
    assert.equal(cover({ png: "invalid", webp: image }).mime, "image/webp");
  }
  for (const width of [0, 2049, 0xffffffff]) {
    const image = Buffer.from(png, "base64");
    image.writeUInt32BE(width, 16);
    image.writeUInt32BE(crc32(image.subarray(12, 29)), 29);
    assert.equal(cover({ png: image.toString("base64") }), undefined);
  }
  const oversized = Buffer.from(lossless);
  oversized.writeUInt32LE(2048, 9);
  const mismatched = Buffer.from(extended);
  mismatched[12] = 4;
  const large = Buffer.alloc(512 * 1024);
  large.write("EXIF");
  large.writeUInt32LE(large.length - 8, 4);
  for (const invalid of [
    riff(mismatched, lossless), riff(oversized), riff(lossy.subarray(0, 18)), riff(extended, lossless, large),
    png.slice(0, -8), webp.slice(0, -4), Buffer.from("<svg onload='alert(1)'/>").toString("base64"),
    Buffer.from("<html>not a cover</html>").toString("base64"),
  ]) assert.equal(cover({ png: invalid, webp: invalid }), undefined);
  assert.equal(cover({ png: webp, webp: png }), undefined);
});

test("member access and the shelf follow live activations, never previews or source grants", async t => {
  const origin = "http://localhost:3000";
  const { app, join } = await publisher(t, origin);
  async function request(path, cookie = "", body, method = body ? "POST" : "GET") {
    return app.request("/api" + path, {
      method, headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify(body),
    });
  }
  async function ok(...args) {
    const res = await request(...args);
    assert.equal(res.status, 200, args[0]);
    return res.json();
  }
  async function member(name, token) {
    const res = await request("/join", "", join(name, token));
    assert.equal(res.status, 200);
    return { id: (await res.json()).user.id, cookie: res.headers.getSetCookie().map(c => c.split(";")[0]).join("; ") };
  }
  const { cookie: admin } = await member("Admin");
  const { cookie: owner } = await member("Owner", (await ok("/invites", admin, {})).token);
  const { cookie: viewer, id } = await member("Viewer", (await ok("/invites", admin, {})).token);
  const path = "/apps/notes";
  const url = revision => path + "/cover/" + revision;
  const summary = async () => routes.apps.output.parse(await ok("/apps", owner)).apps[0];
  async function coverError(path, cookie, status = 404) {
    const res = await request(path, cookie);
    assert.equal(res.status, status);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal(res.headers.get("content-type"), "application/json");
    assert.deepEqual(await res.json(), {
      error: status === 401
        ? { code: "unauthorized", message: "Authentication failed" }
        : { code: "NOT_FOUND", message: "App or revision not found" },
    });
  }
  async function image(revision, cookie, mime, encoded) {
    const res = await request(url(revision), cookie);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), mime);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin");
    const bytes = routes.cover.output.parse(new Uint8Array(await res.arrayBuffer()));
    assert.equal(Buffer.from(bytes).toString("base64"), encoded);
  }

  const original = project("notes", "Notes", { "milk-cover.png": png });
  const { revisionId: first } = await ok("/deploy", owner, original);
  const initial = await summary();
  assert.equal(initial.hasCover, true);
  assert.equal(routes.detail.output.parse(await ok(path, owner)).hasCover, true);
  assert.deepEqual((await ok(path + "/checkout", owner)).source, original.source);
  await coverError(url(first), admin);
  await coverError(url(first), "", 401);
  await coverError(url(first), viewer);
  await ok(path + "/members/" + id, owner, { role: "viewer" }, "PUT");
  await image(first, viewer, "image/png", png);
  assert.equal((await request(path + "/checkout", viewer)).status, 403);

  const { revisionId: second } = await ok("/deploy", owner, {
    ...project("notes", "Notes", { "milk-cover.webp": webp }), version: 1, preview: true,
  });
  assert.deepEqual(await summary(), initial);
  await coverError(url(second), owner);
  await image(first, owner, "image/png", png);
  await ok("/revisions/" + second + "/promote", owner, { version: 1 });
  assert.notEqual((await summary()).updatedAt, initial.updatedAt);
  await coverError(url(first), viewer);
  await image(second, viewer, "image/webp", webp);
  await ok("/revisions/" + first + "/rollback", owner, { version: 2 });
  assert.equal((await summary()).version, 3);
  await coverError(url(second), owner);
  await image(first, viewer, "image/png", png);
  const { revisionId: bare } = await ok("/deploy", owner, {
    ...project("notes", "Notes"), version: 3, preview: true,
  });
  await ok("/revisions/" + bare + "/promote", owner, { version: 3 });
  assert.equal("hasCover" in await summary(), false);
  await coverError(url(first), viewer);
  await coverError(url(bare), viewer);
  await ok("/revisions/" + first + "/rollback", owner, { version: 4 });
  await image(first, viewer, "image/png", png);
  await ok(path + "/members/" + id, owner, undefined, "DELETE");
  await coverError(url(first), viewer);
  await ok(path + "/members/" + id, owner, { role: "viewer" }, "PUT");
  await image(first, viewer, "image/png", png);
  assert.equal((await request(path + "/checkout", viewer)).status, 403);

  for (const [slug, assets] of [
    ["plain", {}],
    ["broken", { "milk-cover.png": png.slice(0, 12) }],
    ["oversized", { "milk-cover.png": png.slice(0, 12) + "A".repeat(700000) }],
    ["nested", { "images/milk-cover.png": png }],
    ["vector", { "milk-cover.svg": Buffer.from("<svg/>").toString("base64") }],
  ]) {
    const input = project(slug, slug);
    const { revisionId } = await ok("/deploy", owner, { ...input, assets: { ...input.assets, ...assets } });
    await coverError("/apps/" + slug + "/cover/" + revisionId, owner);
    assert.equal("hasCover" in (await ok("/apps/" + slug, owner)), false);
  }
  assert.deepEqual((await ok("/apps", owner)).apps.filter(a => a.hasCover).map(a => a.slug), ["notes"]);
});
