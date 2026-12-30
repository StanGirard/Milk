import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { Hono } from "hono";
import { create } from "tar";
import { encoding, representations } from "../../apps/server/src/runtime/representations.js";
import { missingPage, registerStatic } from "../../apps/server/src/runtime/static.js";

test("only an open portal without session credentials serves the public home", async t => {
  const cwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "milk-home-"));
  t.after(() => {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  });
  process.chdir(root);
  mkdirSync("dist/web", { recursive: true });
  writeFileSync("dist/web/index.html", '<head></head><body><div id="root"></div></body>');
  const origin = "https://milk.example.org";
  const open = new Hono(), closed = new Hono();
  registerStatic(open, origin, undefined, true);
  registerStatic(closed, origin);
  const shell = await (await closed.request("/")).text();
  assert.match(shell, /<div id="root"><\/div>/);
  assert.equal(await (await open.request("/")).text(), shell);
  const page = '<link rel="canonical" href="__MILK_ORIGIN__/" /><h1>Milk</h1>' +
    "<code>__MILK_ORIGIN__/downloads/milk-cli.tgz</code>" + "Milk ".repeat(512);
  writeFileSync("dist/web/home.html", page);
  const landing = await open.request("/?source=ignored", { headers: {
    "X-Forwarded-Host": "invalid.example.org", cookie: "theme=light", "Accept-Encoding": "br",
  } });
  assert.equal(landing.status, 200);
  assert.equal(landing.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(landing.headers.get("cache-control"), "private, no-store");
  assert.equal(landing.headers.get("vary"), "Cookie, Authorization, Accept-Encoding");
  assert.equal(landing.headers.get("content-encoding"), "br");
  assert.equal(brotliDecompressSync(Buffer.from(await landing.arrayBuffer())).toString(), page.replaceAll("__MILK_ORIGIN__", origin));
  assert.equal(await (await closed.request("/")).text(), shell);
  const credentials: HeadersInit[] = [
    { cookie: "better-auth.session_token=synthetic" },
    { cookie: "theme=light; __Secure-better-auth.session_token=synthetic" },
    { authorization: "Bearer synthetic" },
  ];
  for (const headers of credentials) {
    const response = await open.request("/", { headers });
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(await response.text(), shell);
  }
  for (const path of ["/login", "/register", "/join", "/reset", "/members", "/tokens", "/connections",
    "/variables", "/acces/demo", "/studio/demo", "/apps/demo", "/apps/demo/preview/draft"]) {
    assert.equal(await (await open.request(path)).text(), shell, path);
  }
  assert.equal((await open.request("/home.html")).status, 404);
});

test("public file allowlist and CLI archive delivery from a clean deployment root", async t => {
  const cwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "milk-files-"));
  t.after(() => {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  });
  process.chdir(root);
  mkdirSync("dist/web/assets", { recursive: true });
  mkdirSync("examples/registry", { recursive: true });
  writeFileSync("examples/registry/gallery.css", "body{}");
  writeFileSync("examples/registry/gallery.js", "export {}");
  writeFileSync("examples/registry/LICENSE", "License");
  writeFileSync("dist/web/assets/index-abCD_12.js", "console.log(1)");
  writeFileSync("dist/cli.mjs", "console.log(2)");
  symlinkSync("../../cli.mjs", "dist/web/assets/link.js");
  await create({ cwd: "dist", gzip: true, file: "dist/milk-cli.tgz" }, ["cli.mjs"]);
  const archive = readFileSync("dist/milk-cli.tgz");

  const app = new Hono();
  registerStatic(app);
  const res = await app.request("/downloads/milk-cli.tgz");
  assert.equal(res.headers.get("content-type"), "application/gzip");
  assert.match(res.headers.get("content-disposition")!, /attachment/);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), archive);
  assert.equal((await app.request("/downloads/cli.mjs")).status, 404);
  assert.equal((await app.request("/assets/link.js")).status, 404);
  const source = "export const test = 123456789;\n".repeat(512);
  writeFileSync("dist/sdk.js", source);
  const sdk = await app.request("/sdk.js", { headers: { "Accept-Encoding": "br, gzip" } });
  assert.equal(sdk.headers.get("content-encoding"), "br");
  assert.equal(sdk.headers.get("vary"), "Accept-Encoding");
  assert.match(sdk.headers.get("cache-control")!, /public, no-cache/);
  assert.equal(brotliDecompressSync(Buffer.from(await sdk.arrayBuffer())).toString(), source);
  const tag = sdk.headers.get("etag")!;
  assert.ok(tag);
  const cached = await app.request("/sdk.js", { headers: { "If-None-Match": tag } });
  assert.equal(cached.status, 304);
  assert.equal(await cached.text(), "");
  assert.equal(cached.headers.get("etag"), tag);
  assert.equal(cached.headers.get("access-control-allow-origin"), "*");
  writeFileSync("dist/sdk.js", source + "// update");
  const fresh = await app.request("/sdk.js", { headers: { "If-None-Match": tag } });
  assert.notEqual(fresh.headers.get("etag"), tag);
  assert.equal(await fresh.text(), source + "// update");
  // Hashed files stay cached. A packed copy only goes to browsers that ask for it.
  writeFileSync("dist/web/assets/index-abCD_12.js.br", brotliCompressSync("console.log(1)"));
  writeFileSync("dist/web/assets/plain-abCD_12.css", "body{}");
  const asset = async (path: string, accept?: string) => {
    const res = await app.request("/assets/" + path, { headers: accept ? { "Accept-Encoding": accept } : {} });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("cache-control")!, /max-age=31536000, immutable/);
    assert.equal(res.headers.get("vary"), "Accept-Encoding");
    return { type: res.headers.get("content-type"), encoding: res.headers.get("content-encoding"), body: Buffer.from(await res.arrayBuffer()) };
  };
  for (const accept of [undefined, "gzip", "gzip, br;q=0", "br;q=0.0, gzip"]) {
    const { encoding, body } = await asset("index-abCD_12.js", accept);
    assert.equal(encoding, null);
    assert.equal(body.toString(), "console.log(1)");
  }
  for (const accept of ["gzip, deflate, br, zstd", "br;q=0.5", "br"]) {
    const { type, encoding, body } = await asset("index-abCD_12.js", accept);
    assert.equal(type, "text/javascript; charset=utf-8");
    assert.equal(encoding, "br");
    assert.equal(brotliDecompressSync(body).toString(), "console.log(1)");
  }
  assert.equal((await asset("plain-abCD_12.css", "br")).encoding, null);
  assert.equal((await app.request("/assets/index-abCD_12.js.br")).status, 404);
  const missing = await app.request("/assets/gone-abCD_12.js", { headers: { "Accept-Encoding": "br" } });
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("cache-control"), null);
  // Link previews carry the public address. Browsers get a page for a wrong one.
  writeFileSync("dist/web/index.html", "<head>\n  </head><body>Milk</body>");
  writeFileSync("dist/web/preview.jpg", "image");
  const site = new Hono();
  registerStatic(site, "https://milk.example.org/");
  site.notFound(async c => await missingPage(c) ?? c.json({ error: "NOT_FOUND" }, 404));
  const page = await site.request("/");
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  assert.match(await page.text(), /<meta property="og:image" content="https:\/\/milk\.example\.org\/preview\.jpg" \/>\n  <\/head>/);
  assert.equal((await site.request("/preview.jpg")).headers.get("content-type"), "image/jpeg");
  const wrong = (path: string, init: RequestInit = {}) =>
    site.request(path, { headers: { Accept: "text/html,*/*;q=0.8" }, ...init });
  const lost = await wrong("/tarifs");
  assert.equal(lost.status, 404);
  assert.match(await lost.text(), /<body>Milk/);
  for (const response of [await wrong("/api/nothing"), await wrong("/assets/gone.js"), await wrong("/demo/x/y.js"),
    await wrong("/tarifs", { method: "POST" }), await wrong("/tarifs", { headers: { Accept: "*/*" } })]) {
    assert.equal(response.status, 404);
    assert.doesNotMatch(await response.text(), /Milk/);
  }
  // Without the built portal, every page is a plain 404.
  rmSync("dist/web/index.html");
  for (const path of ["/", "/tarifs"]) {
    const response = await wrong(path);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "NOT_FOUND" });
  }
  assert.equal((await app.request("/registry?next=other")).headers.get("location"), "/registry/");
  assert.equal(await (await app.request("/registry/gallery.css")).text(), "body{}");
  assert.equal(await (await app.request("/registry/gallery.js")).text(), "export {}");
  assert.equal(await (await app.request("/registry/LICENSE")).text(), "License");
});

test("file compression respects explicit exclusions, preferences and byte limits", async () => {
  assert.equal(encoding("gzip, br;q=0.1"), "gzip");
  assert.equal(encoding("gzip;q=1.0, Br ; q=1"), "br");
  assert.equal(encoding("br;q=0.000 , gzip;q=0"), undefined);
  assert.equal(encoding("br;q=0,*"), "gzip");
  assert.equal(encoding("*;q=0, br;q=1"), "br");
  assert.equal(encoding("gzip", true), undefined);
  assert.equal(encoding("br;q=invalid"), undefined);
  const files = representations(6);
  for (const key of ["a", "b", "c"]) await files.prepare(key, Buffer.from("ok"));
  assert.equal(files.get("a")?.bytes.toString(), "ok");
  await files.prepare("d", Buffer.from("ok"));
  assert.equal(files.get("b"), undefined);
  assert.equal(files.get("a")?.bytes.toString(), "ok");
  await files.prepare("big", Buffer.from("no room"));
  assert.equal(files.get("big"), undefined);
  assert.equal(files.get("a")?.bytes.toString(), "ok");
});
