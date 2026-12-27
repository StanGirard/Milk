import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { esbuildNotices, notices } from "./notices.mjs";

const read = path => readFileSync(path, "utf8").trimEnd();

test("deterministic notices group identical terms and retain both icon licenses", () => {
  const ids = ["react-dom", "lucide-react", "scheduler", "react"].map(name => "node_modules/" + name + "/index.js");
  const text = notices(ids, "portal");
  assert.equal(text, notices([...ids.reverse(), ...ids], "portal"));
  assert.equal(text.split(read("node_modules/react/LICENSE")).length, 2);
  assert.match(text, /react@\S+, react-dom@\S+, scheduler@\S+/);
  assert.ok(text.includes(read("node_modules/lucide-react/LICENSE")));
  assert.match(text, /Lucide Icons and Contributors/);
  assert.match(text, /Cole Bemis/);
  assert.equal(notices(), "/*\nMilk\n" + read("LICENSE") + "\n*/\n");
});

test("exclude tree-shaken inputs and reject missing lock entries, unreviewed terms and SDK dependencies", () => {
  const inputs = { "node_modules/unknown/index.js": { bytesInOutput: 0 } };
  const metadata = { outputs: { "cli.mjs": { inputs } } };
  assert.equal(esbuildNotices(metadata, "cli"), notices());
  inputs["node_modules/unknown/index.js"].bytesInOutput = 1;
  assert.throws(() => esbuildNotices(metadata, "cli"), /Missing lock entry/);
  assert.throws(() => notices(["node_modules/pg/index.js"]), /unreviewed license/);
  assert.throws(() => notices(["node_modules/yaml/index.js"], "sdk"), /dependency-free/);
});
