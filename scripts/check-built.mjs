// Run every check that needs npm run build: Chromium journeys, the packaged
// CLI, notices, SMTP and the smoke test. Extra arguments go to node --test.
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { globSync } from "node:fs";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";

const specs = [
  ...globSync("{apps,packages,tests}/**/*.browser.{mjs,ts}").sort(),
  "packages/sdk/test/browser.mjs", "tests/runtime/browser.ts", "tests/runtime/services.mjs",
  "tests/dev/installed.mjs", "tests/distribution/notices.mjs", "tests/identity/smtp.mjs",
  "scripts/check-registry-roundtrip.mjs", "scripts/smoke.mjs",
];
// Each spec starts its own cluster, server and Chromium. Leave them CPU time.
execFileSync(process.execPath, ["--import", "tsx", "--test", "--test-concurrency=2",
  ...process.argv.slice(2), ...specs], { stdio: "inherit" });

const pilots = globSync("examples/*/browser.spec.mjs").sort();
execFileSync(process.execPath, ["node_modules/@playwright/test/cli.js", "test", ...pilots, "--workers=1"],
  { stdio: "inherit" });

// The gallery check expects its documented static server.
const gallery = serve({ fetch: new Hono().use(serveStatic({ root: "dist/web" })).fetch, hostname: "127.0.0.1", port: 8086 });
await once(gallery, "listening");
try {
  const { stdout } = await promisify(execFile)(process.execPath, ["examples/registry/browser.mjs"]);
  process.stdout.write(stdout);
} finally {
  gallery.close();
}
