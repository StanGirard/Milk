import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inventory } from "./licenses.mjs";

test("sort lock paths, preserve nested copies and flag incomplete notices", () => {
  const packages = {
    "": { name: "root" },
    "node_modules/x/node_modules/@a/b": { version: "2", dev: true, license: " " },
    "node_modules/x": { version: "1", optional: true, license: "SEE LICENSE IN COPYING" },
    "node_modules/@a/b": { version: "1", license: "(MIT OR ISC)" },
    "node_modules/y": { version: "3" },
  };
  const rows = inventory({ packages });
  assert.deepEqual(rows, inventory({ packages: Object.fromEntries(Object.entries(packages).reverse()) }));
  assert.deepEqual(rows.map(row => [row.name, row.version, row.missingLicense]), [
    ["@a/b", "1", false], ["x", "1", true], ["@a/b", "2", true], ["y", "3", true],
  ]);
  assert.equal(rows[0].license, "(MIT OR ISC)");
  assert.ok(rows[1].optional && rows[2].devOnly);
  assert.equal(rows[3].license, null);
  assert.throws(() => inventory({ packages: {} }), /Empty/);
  assert.throws(() => inventory({ packages }, new Map([["node_modules/missing", new Set()]])), /Missing/);
});

test("report all pinned packages and actual bundle contributions as JSON", () => {
  const { packages } = JSON.parse(readFileSync("package-lock.json", "utf8"));
  const rows = JSON.parse(execFileSync(process.execPath, ["scripts/licenses.mjs"], { encoding: "utf8" }));
  assert.deepEqual(rows.map(row => row.path), Object.keys(packages).filter(Boolean).sort());
  for (const row of rows) {
    assert.equal(row.version, packages[row.path].version);
    assert.equal(row.devOptional, !!packages[row.path].devOptional);
    assert.equal(row.license, packages[row.path].license);
    assert.equal(row.missingLicense, false);
  }
  const entry = name => rows.find(row => row.path === "node_modules/" + name);
  assert.deepEqual(entry("commander").bundledIn, ["cli"]);
  for (const name of ["scheduler", "three", "@fontsource-variable/bricolage-grotesque", "@fontsource-variable/dm-sans"]) {
    assert.deepEqual(entry(name).bundledIn, ["portal"], name);
  }
  assert.deepEqual(entry("zod").bundledIn, ["cli", "portal", "vite"]);
  assert.deepEqual(entry("typescript").bundledIn, []);
  assert.deepEqual(entry("pg").bundledIn, []);
  assert.equal(entry("pg").devOnly, false);
  assert.equal(entry("typescript").devOnly, true);
});
