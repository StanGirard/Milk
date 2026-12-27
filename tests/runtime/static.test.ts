import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { Hono } from "hono";
import { create } from "tar";
import { registerStatic } from "../../apps/server/src/runtime/static.js";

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
  assert.equal((await app.request("/registry?next=other")).headers.get("location"), "/registry/");
  assert.equal(await (await app.request("/registry/gallery.css")).text(), "body{}");
  assert.equal(await (await app.request("/registry/gallery.js")).text(), "export {}");
  assert.equal(await (await app.request("/registry/LICENSE")).text(), "License");
});
