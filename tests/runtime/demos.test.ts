import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Hono } from "hono";
import { registerDemos } from "../../apps/server/src/runtime/demos.js";

test("the front page apps are public, isolated and limited to their web files", async t => {
  const cwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "milk-demos-"));
  t.after(() => {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  });
  process.chdir(root);
  mkdirSync("dist/starters", { recursive: true });
  const source = Object.fromEntries(Object.entries({
    "milk.yaml": "app: stock", "web/index.html": "<h1>Stock</h1>", "web/app.js": "export {}", "web/notes.unknown": "",
  }).map(([name, text]) => [name, Buffer.from(text).toString("base64")]));
  for (const slug of ["stock", "pistes"]) writeFileSync(`dist/starters/${slug}.json`, JSON.stringify(source));

  const app = new Hono();
  registerDemos(app, "https://milk.example");
  const page = await app.request("/demo/stock/index.html");
  assert.equal(await page.text(), "<h1>Stock</h1>");
  assert.match(page.headers.get("content-type")!, /^text\/html/);
  const policy = page.headers.get("content-security-policy")!;
  assert.match(policy, /^sandbox allow-scripts; default-src 'none'/);
  assert.match(policy, /frame-ancestors https:\/\/milk\.example;/);
  assert.match(policy, /connect-src https:\/\/milk\.example\/demo\/stock\/$/);
  const script = await app.request("/demo/stock/app.js");
  assert.equal(script.headers.get("access-control-allow-origin"), "*");
  assert.match(script.headers.get("content-type")!, /^text\/javascript/);
  for (const path of ["stock/milk.yaml", "stock/notes.unknown", "stock/absent.js", "stock/..%2fmilk.yaml", "stock/%5f_proto__",
    "pistes/index.html", "conges/index.html", "..%2fstarters/index.html"]) {
    assert.equal((await app.request("/demo/" + path)).status, 404, path);
  }
});
