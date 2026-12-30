// Run after npm run build. Exercise the production routes and the installed files.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { extract, list } from "tar";
import { registerStatic } from "../../apps/server/src/runtime/static.ts";
import { bundles, inventory } from "../../scripts/licenses.mjs";

const read = path => readFileSync(path, "utf8");
const milk = read("LICENSE").trimEnd();

test("hosted JS, offline CLI install and nested dev assets carry the locked licenses", async t => {
  const root = mkdtempSync(join(tmpdir(), "milk-notices-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = new Hono();
  registerStatic(app);
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  t.after(() => server.close());
  await once(server, "listening");
  async function get(path) {
    const response = await fetch("http://127.0.0.1:" + server.address().port + path);
    assert.equal(response.status, 200, path);
    return Buffer.from(await response.arrayBuffer());
  }

  const archive = join(root, "milk-cli.tgz");
  writeFileSync(archive, await get("/downloads/milk-cli.tgz"));
  const files = ["package.json", "cli.mjs", "sdk.js", "dev.tgz"];
  async function checkArchive(file) {
    const paths = [];
    await list({ file, onReadEntry(entry) {
      assert.equal(entry.type, "File");
      if (entry.path === "package/cli.mjs") assert.ok(entry.mode & 0o111);
      paths.push(entry.path);
    } });
    assert.deepEqual(paths, files.map(name => "package/" + name));
  }
  await checkArchive(archive);
  const options = { cwd: root, env: { PATH: process.env.PATH, HOME: root }, encoding: "utf8" };
  execFileSync("npm", ["install", "--offline", "-g", "--prefix", root, archive], options);
  const milkBin = join(root, "bin/milk");
  assert.equal(execFileSync(milkBin, ["--version"], options).trim(), "1.10.0");
  const pkg = join(root, "lib/node_modules/milk-cli");
  const cli = read(join(pkg, "cli.mjs"));
  assert.ok(cli.startsWith("#!/usr/bin/env node\n"));

  // The installed CLI creates the local download before checking the Docker host.
  execFileSync(milkBin, ["init", "notes"], options);
  const dev = spawnSync(milkBin, ["dev", "--json"], {
    ...options, cwd: join(root, "notes"), env: { ...options.env, DOCKER_HOST: "invalid" },
  });
  assert.equal(dev.status, 1);
  assert.equal(JSON.parse(dev.stdout).error.code, "LOCAL_ONLY");
  const downloads = globSync(".milk-dev/*/*.tgz", { cwd: root });
  assert.equal(downloads.length, 1);
  const download = join(root, downloads[0]);
  await checkArchive(download);
  const local = join(root, "local");
  mkdirSync(local);
  await extract({ file: download, cwd: local, strict: true });
  for (const file of files) {
    assert.deepEqual(readFileSync(join(local, "package", file)), readFileSync(join(pkg, file)));
  }

  const sdk = await get("/sdk.js");
  assert.deepEqual(sdk, readFileSync(join(pkg, "sdk.js")));
  const plugin = await get("/downloads/milk-vite.tgz");
  const expected = new Map([["dist/sdk.js", sdk], ["dist/milk-vite.tgz", plugin],
    ["dist/share-font.woff2", readFileSync("node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2")]]);
  const pluginDir = join(root, "vite");
  mkdirSync(pluginDir);
  const pluginPath = join(pluginDir, "milk-vite.tgz");
  writeFileSync(pluginPath, plugin);
  await extract({ file: pluginPath, cwd: pluginDir, strict: true });
  const vite = read(join(pluginDir, "package/index.mjs"));
  const portal = [];
  for (const file of readdirSync("dist/web/assets").filter(name => name.endsWith(".js"))) {
    const bytes = await get("/assets/" + file);
    expected.set("dist/web/assets/" + file, bytes);
    portal.push(bytes.toString());
  }
  assert.ok(portal.length);
  await extract({ file: join(pkg, "dev.tgz"), cwd: root, strict: true }, [...expected.keys()]);
  for (const [path, bytes] of expected) assert.deepEqual(readFileSync(join(root, path)), bytes);

  const rows = inventory(JSON.parse(read("package-lock.json")), await bundles());
  for (const [target, scripts] of Object.entries({ cli: [cli], sdk: [sdk.toString()], vite: [vite], portal })) {
    for (const script of scripts) {
      assert.equal(script.split(milk).length, 2, target);
      assert.ok(!script.includes(process.cwd()) && !script.includes(root));
    }
    for (const row of rows.filter(row => row.bundledIn.length)) {
      const label = row.name + "@" + row.version;
      const matches = scripts.filter(script => script.includes(label));
      assert.equal(matches.length > 0, row.bundledIn.includes(target), target + " " + label);
      // Match the line endings used by notices.mjs, including CRLF source
      // licenses such as Croner's. All other characters must match exactly.
      const terms = read(row.path + (row.name === "tar" ? "/LICENSE.md" : "/LICENSE")).replaceAll("\r\n", "\n").trimEnd();
      for (const script of matches) assert.ok(script.includes(terms), label);
    }
  }
});
