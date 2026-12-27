import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const blocks = ["@milk/brief", "@milk/triage"];
const files = ["brief.css", "brief.js", "deadlines.js", "triage.css", "triage.js"];

export async function install({ root, cli, origin }) {
  // Give the real Milk catalog a separate address that can disappear independently.
  const requested = new Set();
  const registry = createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    if (!/^\/r\/[a-z-]+\.json$/.test(path)) return res.writeHead(404).end();
    requested.add(path);
    try {
      const response = await fetch(origin + req.url, { redirect: "error" });
      const body = await response.text();
      res.writeHead(response.status, { "content-type": "application/json" }).end(body);
    } catch {
      res.writeHead(502).end();
    }
  });
  registry.listen(0, "127.0.0.1");
  await once(registry, "listening");
  const address = "http://127.0.0.1:" + registry.address().port;
  const cwd = join(root, "marches");
  async function shadcn(...args) {
    const result = await promisify(execFile)("npx", ["--offline", "-y", "shadcn@4.24.1", ...args], {
      cwd, timeout: 30000,
      env: {
        PATH: process.env.PATH, HOME: root, SHADCN_TELEMETRY_DISABLED: "1",
        npm_config_cache: process.env.npm_config_cache || process.env.NPM_CONFIG_CACHE || join(homedir(), ".npm"),
      },
    }).catch(() => { throw new Error("shadcn " + args.join(" ") + " failed. Check the offline cache."); });
    return result.stdout;
  }
  try {
    cli(root, "", "init", "marches", "--registry", address);
    const file = join(cwd, "components.json");
    const config = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(config.registries["@milk"], address + "/r/{name}.json");
    // These vanilla blocks need no Tailwind palette from ui.shadcn.com.
    config.tailwind.baseColor = "";
    writeFileSync(file, JSON.stringify(config, null, 2));

    const { items } = JSON.parse(await shadcn("search", "@milk", "--json"));
    for (const block of blocks) assert.ok(items.some(item => item.addCommandArgument === block));
    const plan = await shadcn("add", ...blocks, "--dry-run");
    for (const name of files) assert.ok(plan.includes("src/milk-ui/" + name), name);
    const dir = join(cwd, "src/milk-ui");
    assert.ok(!existsSync(dir));
    await shadcn("add", ...blocks, "--yes");
    assert.deepEqual(readdirSync(dir).sort(), files);
    for (const name of ["registry", "deadlines", "brief", "triage"]) {
      assert.ok(requested.has("/r/" + name + ".json"), name);
    }
  } finally {
    await new Promise(resolve => registry.close(resolve));
  }
  await assert.rejects(fetch(address + "/r/brief.json"), error => error.cause?.code === "ECONNREFUSED");
  return cwd;
}
