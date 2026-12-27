import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "yaml";
import { starterManifest } from "../../apps/server/src/publisher/starters.js";

test("starter manifests keep comments and string slugs with either line ending", () => {
  for (const separator of ["\n", "\r\n"]) {
    for (const slug of ["true", "null", "festival-2026"]) {
      const original = ["# Project", 'app: "pistes" # editable', "frontend: web"].join(separator);
      const { yaml, manifest } = starterManifest(original, slug);
      assert.equal(manifest.app, slug);
      assert.deepEqual(parse(yaml), manifest);
      assert.match(yaml, /# editable/);
    }
  }
  assert.throws(() => starterManifest("frontend: web", "festival"));
});
