import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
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
  assert.equal((await app.request("/assets/index-abCD_12.js")).status, 200);
  assert.equal((await app.request("/registry?next=other")).headers.get("location"), "/registry/");
  assert.equal(await (await app.request("/registry/gallery.css")).text(), "body{}");
  assert.equal(await (await app.request("/registry/gallery.js")).text(), "export {}");
  assert.equal(await (await app.request("/registry/LICENSE")).text(), "License");
});
