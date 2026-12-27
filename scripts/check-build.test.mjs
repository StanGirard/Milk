import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { brotliDecompressSync } from "node:zlib";

test("build compiles only present entries and runs optional packaging last", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "milk-build-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const build = () => execFileSync(process.execPath, [resolve("scripts/build.mjs")], { cwd });
  const write = (file, contents) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), contents);
  };
  const read = (file) => readFileSync(join(cwd, file), "utf8");
  build();
  assert.equal(existsSync(join(cwd, "dist")), false);

  write("apps/server/src/main.ts", 'const n: number = 42; console.log(n);');
  write("packages/cli/src/index.ts", 'export const value: string = "cli";');
  write("packages/sdk/src/index.ts", "export const milk = { version: 1 };");
  write("apps/control/index.html", "<title>Control</title><script type=module src=/main.js></script>");
  write("apps/control/main.js", "document.title = 'Milk';");
  write("packages/cli/build.mjs", `
    import { value } from "../../dist/cli.mjs";
    import { writeFileSync } from "node:fs";
    writeFileSync("dist/packaged", value);
  `);
  write("examples/registry/build.mjs", `
    import { copyFileSync } from "node:fs";
    copyFileSync("dist/web/index.html", "dist/registry");
  `);
  build();
  assert.equal(execFileSync(process.execPath, ["dist/server.mjs"], { cwd, encoding: "utf8" }), "42\n");
  assert.equal(read("dist/packaged"), "cli");
  assert.match(read("dist/registry"), /<title>Control<\/title>/);
  const [script] = readdirSync(join(cwd, "dist/web/assets")).filter(name => name.endsWith(".js"));
  assert.equal(brotliDecompressSync(readFileSync(join(cwd, "dist/web/assets", script + ".br"))).toString(),
    read("dist/web/assets/" + script));
  const window = {};
  runInNewContext(read("dist/sdk.js"), { window });
  assert.equal(window.milk.version, 1);
});
