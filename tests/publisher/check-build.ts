import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { validateArchive } from "../../apps/server/src/publisher/archive.js";
import type { Files } from "../../packages/core/src/index.js";

const manifest = { app: "control", frontend: "dist/web" };
const source = { "milk.yaml": Buffer.from(JSON.stringify(manifest)).toString("base64") };
const assets: Files = { "index.html": readFileSync("dist/web/index.html").toString("base64") };
for (const entry of readdirSync("dist/web/assets", { withFileTypes: true })) {
  assert.ok(entry.isFile() && !entry.name.startsWith("."));
  const path = "assets/" + entry.name;
  assets[path] = readFileSync("dist/web/" + path).toString("base64");
}
assert.ok(Object.keys(assets).some(path => path.endsWith(".js")));
const { input } = validateArchive({ manifest, source, assets });
assert.deepEqual(input.assets, assets);
console.log("Validated", Object.keys(assets).length, "built frontend files");
