import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, statSync, symlinkSync, truncateSync, unlinkSync, writeFileSync,
} from "node:fs";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createAuth } from "../../apps/server/src/auth/index.js";
import { migrate } from "../../apps/server/src/base/index.js";
import { validateArchive } from "../../apps/server/src/publisher/archive.js";
import { migrationPlan } from "../../packages/core/src/migration.js";
import { cluster } from "../auth/cluster.js";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { build } from "esbuild";
import { list } from "tar";
import { build as buildVite } from "vite";
import { MAX_FILE_BYTES, routes, type Checkout, type DeployInput, type Problem } from "../../packages/core/src/index.js";

const execute = promisify(execFile);
const read = (file: string) => readFileSync(file, "utf8");

test("installed milk CLI against the HTTP contract", async t => {
  const root = mkdtempSync(join(tmpdir(), "milk-cli-"));
  // Resolve npm packages from the repository for the externalized build step only.
  const stage = mkdtempSync(resolve("node_modules/.milk-test-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(stage, { recursive: true, force: true });
  });
  const dist = join(stage, "dist");
  await build({
    entryPoints: ["packages/cli/src/index.ts"], outfile: join(dist, "cli.mjs"),
    bundle: true, packages: "external", platform: "node", target: "node22", format: "esm",
  });
  await build({
    entryPoints: ["packages/sdk/src/index.ts"], outfile: join(dist, "sdk.js"),
    bundle: true, platform: "browser", format: "iife",
  });
  writeFileSync(join(dist, "unrelated.txt"), "not in archive");
  execFileSync(process.execPath, [resolve("packages/cli/build.mjs")], { cwd: stage });
  const archive = join(dist, "milk-cli.tgz");
  const files: string[] = [];
  await list({ file: archive, onReadEntry(entry) {
    assert.equal(entry.type, "File");
    files.push(entry.path);
    if (entry.path === "package/cli.mjs") assert.ok(entry.mode! & 0o111);
  } });
  assert.deepEqual(files, ["package/package.json", "package/cli.mjs", "package/sdk.js"]);

  const pool = cluster(t);
  await migrate(pool);
  const app = new Hono();
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://localhost:" + address.port;
  const bootstrapToken = randomUUID();
  const auth = createAuth({ pool, publicOrigin: origin, bootstrapToken, secret: randomUUID() });
  auth.register(app);
  app.get("/downloads/milk-cli.tgz", () =>
    new Response(readFileSync(archive), { headers: { "content-type": "application/gzip" } }));

  // Publisher contract fixture behind the real workspace authentication guard.
  const requests: DeployInput[] = [];
  const apps = new Map<string, Checkout>();
  let denied = false;
  let planned = false;
  let sharing: "private" | "password" | "public" = "private";
  const picture = "f".repeat(32) + ".png";
  const anonymous: string[] = [];
  app.get("/api/public/sample/card", c => {
    assert.equal(c.req.header("authorization"), undefined);
    assert.equal(c.req.header("cookie"), undefined);
    anonymous.push(c.req.method);
    return c.json({ slug: "sample", version: 1, title: "Sales summary", description: "Activity",
      file: picture, artwork: "custom" });
  });
  app.get("/share/sample/" + picture, c => {
    assert.equal(c.req.header("authorization"), undefined);
    assert.equal(c.req.header("cookie"), undefined);
    anonymous.push(c.req.method);
    return c.body("test", 200, { "content-type": "image/png", "content-length": "4" });
  });
  let checkoutOverride: unknown;
  let problems: Problem[] | undefined;
  app.all("/api/*", async c => {
    await auth.requireActor(c);
    const send = (data: unknown, status = 200) => Response.json(data, { status });
    const req = { url: c.req.path, method: c.req.method };
    if (req.url === "/api/links/resolve" && req.method === "POST") {
      const { host } = routes.resolveAppLink.input.parse(await c.req.json());
      return host === "app.example.org" ? send({ slug: "sample" }) : send({ error: { code: "NOT_FOUND" } }, 404);
    }
    if (req.url === "/api/apps/sample/schema/plan" && req.method === "POST") {
      const body = routes.schemaPlan.input.parse(await c.req.json());
      return send(migrationPlan({ version: 1, schema: { tables: { history: {
        visibility: "report", columns: { count: "number" },
      } } } }, body.schema ?? undefined));
    }
    if (req.url === "/api/apps/sample/schema") {
      return send({ version: 1, revisionId: "original", schema: { tables: { history: {
        visibility: "report", columns: { count: "number" },
      } } } });
    }
    if (req.url === "/api/apps/sample" && req.method === "GET") {
      const { revisionId, version } = apps.get("sample")!;
      const now = new Date().toISOString();
      return send({
        ...(sharing === "private" ? {} : { public: true, passwordProtected: sharing === "password" }),
        slug: "sample", name: "Sample", description: "", role: denied ? "editor" : "owner",
        ownerName: "Author", version, revisionId, updatedAt: now, favorite: false,
        database: "disabled", tables: [], connections: [], members: [],
        revisions: ["candidate", "original"].map(id => ({
          id, createdAt: now, authorName: "Author", changes: [],
          preview: id === "candidate", baseVersion: id === "candidate" ? 1 : 0,
        })),
      });
    }
    if (req.url === "/api/apps/sample/review/candidate") {
      return send({ version: 1, revisionId: "candidate", baseVersion: 1, state: "draft", codeValid: true, canApprove: true,
        canPublish: true, diagnostics: [], changes: [], schema: null, preview: { openedAt: null, readyAt: null, usedAt: null },
        otherDrafts: 0, organization: false, audience: 1, email: "off", storage: "off", actions: [],
        studioUrl: origin + "/studio/sample?revision=candidate",
        jobs: [{ name: "sum", status: "start", after: { cron: "0 9 * * *", action: { type: "script", table: "history",
          source: { type: "api", method: "GET", api: "stats" }, code: "return { total: data.count };" } } }] });
    }
    if (req.url === "/api/apps/sample/jobs/sync_stats" && req.method === "PATCH") {
      const body = await c.req.json<{ version: number; enabled: boolean }>();
      assert.equal(body.version, 1);
      assert.equal(c.req.header("X-Milk-Job-Intent"), body.enabled ? "enable" : "disable");
      planned = body.enabled;
      return send({ ok: true });
    }
    if (req.url === "/api/apps/sample/job-tests/candidate/sum") {
      assert.equal(req.method, "POST");
      assert.equal(c.req.header("X-Milk-Job-Intent"), "test");
      assert.deepEqual(await c.req.json(), { version: 1, stamp: "b".repeat(64), confirm: true });
      return send({ test: { name: "sum", status: "passed", result: { ok: true, rows: 1, columns: ["sum"] } }, sample: [] });
    }
    if (req.url.startsWith("/api/apps/sample/job-tests/")) {
      const revisionId = req.url.split("/").at(-1);
      return send({ revisionId, version: 1, tests: revisionId === "candidate" ?
        [{ name: "sum", status: "failed", ...(c.req.header("X-Milk-Job-Intent") === "test" && { stamp: "b".repeat(64) }), result: { ok: false, error: "JOB_FIELDS" } }] :
        [{ name: "sync_stats", status: "untested" }] });
    }
    if (req.url === "/api/apps/sample/jobs") {
      return send({ jobs: [{ name: "sync_stats", enabled: planned, nextRun: planned ? "2030-01-01T10:00:00.000Z" : null, definition: {
        cron: "0 * * * *", action: { type: "api_snapshot", table: "history", method: "GET",
          api: "stats", input: { path: "/stats" }, fields: { count: "count" } },
      } }], runs: [] });
    }
    if (req.url === "/api/apps/sample/config") {
      return send({ variables: [], actions: [{
        name: "stats", method: "GET", fields: ["path", "query"], dynamic: true, required: ["path"],
        types: { path: "string", query: "object" }, execution: "scheduled", title: "Stats",
        provider: "http", label: "Team service", enabled: true, source: "team", authorized: false,
      }], declared: ["stats"], requested: ["stats"] });
    }
    if (req.url === "/api/apps/shared-metrics/exchanges") {
      return send({ version: 1, revisionId: "sample", project: {
        id: "target", slug: "shared-metrics", name: "Metrics", ownerId: "a1", ownerName: "Author",
      }, exports: {}, grants: [], projects: [], events: [], offers: [{
        project: { id: "source", slug: "source", name: "Sales", ownerId: "a2", ownerName: "Manager" },
        definition: { source: "source", operation: "revenue", contract: "a359838f-96d1-4273-8816-6bffb16e5935",
          type: "metric", interactive: true, scheduled: true },
      }] });
    }
    if (req.url === "/api/apps/custom-types/config") {
      return send({ variables: [], actions: [{
        name: "alerter", method: "SLACK", fields: ["text"], required: ["text"], types: { text: "string" },
        title: "Not part of generated code", provider: "slack", label: "Team channel", enabled: true,
        source: "team", authorized: true,
      }], declared: [], requested: ["alerter"] });
    }
    if (req.url === "/api/apps/sample/problems" && problems) return send({ problems });
    const lookup = req.url?.match(/^\/api\/apps\/([^/]+)\/checkout$/);
    if (req.method === "GET" && lookup) {
      const app = apps.get(lookup[1]);
      return app ? send(checkoutOverride ?? app) : send({ error: { code: "NOT_FOUND" } }, 404);
    }
    const body = await c.req.text();
    if (req.method === "POST" && req.url === "/api/deploy") {
      const payload = routes.deploy.input.parse(JSON.parse(body));
      requests.push(payload);
      const { manifest, source, preview = false } = payload;
      const slug = manifest.app;
      const current = apps.get(slug);
      if (!!current !== preview || current?.version !== payload.version) {
        return send({ error: { code: "CONFLICT", message: "Wrong base" } }, 409);
      }
      const version = current?.version ?? 1;
      const revisionId = preview ? "candidate" : "original";
      if (!preview) apps.set(slug, { manifest, source, revisionId, version });
      const url = origin + "/apps/" + slug + (preview ? "/preview/" + revisionId : "");
      return send({ slug, preview, version, revisionId, url, changes: [] });
    }
    const action = req.url?.match(/^\/api\/revisions\/(candidate|original)\/(promote|rollback)$/);
    if (req.method === "POST" && action) {
      if (denied) return send({ error: { code: "FORBIDDEN", message: "Owner required" } }, 403);
      const { version } = routes.promote.input.parse(JSON.parse(body));
      const slug = "sample";
      const current = apps.get(slug)!;
      const revisionId = action[1];
      assert.equal(version, current.version);
      assert.equal(revisionId, action[2] === "promote" ? "candidate" : "original");
      current.version++;
      current.revisionId = revisionId;
      return send({ slug, version: current.version, revisionId, url: origin + "/apps/sample", preview: false, changes: [] });
    }
    return send({}, 404);
  });

  const headers = { origin, "content-type": "application/json" };
  const joinResponse = await fetch(origin + "/api/join", {
    method: "POST", headers, body: JSON.stringify({
      token: bootstrapToken, email: "author@example.org", name: "Author", password: randomUUID(),
    }),
  });
  assert.equal(joinResponse.status, 200);
  const cookie = joinResponse.headers.getSetCookie()[0].split(";")[0];
  const issued = await fetch(origin + "/api/tokens", {
    method: "POST", headers: { ...headers, cookie }, body: JSON.stringify({ name: "CLI test" }),
  });
  assert.equal(issued.status, 200);
  const { token, id } = routes.mintToken.output.parse(await issued.json());
  const config = join(root, "config");
  const env = { PATH: process.env.PATH, HOME: root, XDG_CONFIG_HOME: config };
  const prefix = join(root, "prefix");
  await execute("npm", ["install", "-g", "--prefix", prefix, "--no-audit", "--no-fund",
    origin + "/downloads/milk-cli.tgz"], { cwd: root, env });
  const milk = join(prefix, "bin/milk");

  async function run(cwd: string, args: string[], options: {
    error?: string; input?: string; vars?: Record<string, string>;
  } = {}) {
    const command = execute(milk, [...args, "--json"], { cwd, env: { ...env, ...options.vars } });
    command.child.stdin!.end(options.input);
    const result = await command.catch((error: Error & { stdout: string; stderr: string; code: number }) => error);
    assert.ok(!result.stderr.includes(token) && !result.stdout.includes(token));
    assert.equal(result.stderr, "");
    const output = JSON.parse(result.stdout);
    assert.equal("code" in result ? result.code : 0, options.error ? 1 : 0, result.stdout);
    assert.equal(output.error?.code, options.error, result.stdout);
    return output;
  }

  await t.test("offline block copies are self-contained, pinned and never overwrite custom files or cross links", async () => {
    const dir = join(root, "blocs");
    await run(root, ["init", "blocs"]);
    const list = await run(dir, ["blocks", "brief", "@milk/triage", "metric"]);
    assert.deepEqual(list.blocks.map((b: {name: string}) => b.name), ["deadlines", "brief", "triage"]);
    assert.equal(list.connected[0].name, "metric");
    const add = ["add", "brief", "triage", "brief", "--revision", list.registryRevision];
    await run(dir, ["add", "../other"], { error: "UNKNOWN_BLOCK" });
    await run(dir, ["add", "brief", "--revision", "old"], { error: "REGISTRY_CHANGED" });
    const planned = await run(dir, [...add, "--dry-run"]);
    const folder = join(dir, "web/milk-ui");
    assert.ok(!existsSync(folder));
    assert.deepEqual((await run(dir, add)).added, planned.added);
    assert.deepEqual(readdirSync(folder).sort(), ["LICENSE.txt", "brief.css", "brief.js", "deadlines.js", "triage.css", "triage.js"]);
    const page = join(dir, "web/index.html");
    writeFileSync(page, read(page) + '\n<script type="module">import { brief } from "./milk-ui/brief.js"; document.body.append(brief([]))</script>');
    const before = read(page);
    const custom = join(folder, "brief.js");
    writeFileSync(custom, read(custom) + "\n// My version");
    const again = await run(dir, add);
    assert.deepEqual(again.preserved, ["web/milk-ui/brief.js"]);
    assert.deepEqual(again.added, []);
    assert.ok(read(custom).endsWith("// My version"));
    assert.equal(read(page), before);
    assert.equal(before.match(/brief\.css/g)?.length, 1);
    assert.equal((await run(dir, ["check", "--strict"])).codeValid, true);
    symlinkSync(page, join(folder, "kanban.css"));
    await run(dir, ["add", "kanban"], { error: "UNSAFE_PATH" });
    assert.ok(!existsSync(join(folder, "kanban.js")));
    assert.equal(read(page), before);
  });

  await t.test("login rejects invalid tokens, stores private config and checks origin binding", async () => {
    const login = ["login", origin, "--token-stdin"];
    await run(root, login, { input: "wrong", error: "UNAUTHORIZED" });
    assert.ok(!existsSync(config));
    await run(root, ["login", origin], { error: "TOKEN_REQUIRED" });
    const missing = await run(root, ["whoami"], { vars: { MILK_ORIGIN: origin }, error: "LOGIN_REQUIRED" });
    assert.ok(missing.error.message.includes(origin + "/tokens") && missing.error.message.includes("milk login " + origin));
    const pathOnly = await run(root, ["login", origin + "/apps", "--token-stdin"], { input: token, error: "INVALID_ORIGIN" });
    assert.ok(pathOnly.error.message.endsWith(origin));
    const stopped = await run(root, ["login", "http://localhost:9", "--token-stdin"], { input: token, error: "REQUEST_FAILED" });
    assert.match(stopped.error.message, /localhost:9: .+/);
    await run(root, login, { input: token + "\n" });
    const directory = join(config, "milk");
    assert.equal(readdirSync(directory).length, 2);
    for (const name of readdirSync(directory)) assert.equal(statSync(join(directory, name)).mode & 0o777, 0o600);
    await run(root, ["checkout", origin + "/apps/unknown"], { error: "NOT_FOUND" });
    await run(root, ["checkout", "unknown"], { error: "NOT_FOUND" });
    for (const invalid of ["..", "test?x=1", "%2e", "test/nested", "test#frag"]) {
      await run(root, ["checkout", origin + "/apps/unknown/preview/" + invalid], { error: "INVALID_URL" });
    }
    const studio = await run(root, ["checkout", origin + "/studio/unknown"], { error: "INVALID_URL" });
    assert.ok(studio.error.message.includes(origin + "/apps/unknown"));
    await run(root, ["checkout", origin + "/apps/unknown"], {
      vars: { MILK_TOKEN: token, MILK_ORIGIN: "https://elsewhere.example.org" }, error: "ORIGIN_MISMATCH",
    });
    for (const path of ["/apps/unknown", "/apps/unknown/preview/a", "/studio/unknown?revision=a"]) {
      await run(root, ["status", origin + path], {
        vars: { MILK_TOKEN: token, MILK_ORIGIN: "https://elsewhere.example.org" }, error: "ORIGIN_MISMATCH",
      });
    }
    for (const path of ["/apps/unknown/preview/a?token=", "/studio/unknown?revision=a&token=", "/apps/unknown#"]) {
      await run(root, ["status", origin + path + token], { error: "INVALID_URL" });
    }
    await run(root, ["checkout", origin + "/apps/unknown/preview/a", "--if-revision", "b"], { error: "VERSION_CONFLICT" });
    await run(root, ["checkout", "unknown", "--if-revision", "a; b"], { error: "USAGE" });
  });

  await t.test("hidden terminal input accepts the same token without echo", async () => {
    const interactive = execute("script", ["-qec", 'milk login "$ORIGIN" --json', "/dev/null"], {
      cwd: root, timeout: 10000,
      env: { ...env, ORIGIN: origin, PATH: join(prefix, "bin") + ":" + env.PATH },
    });
    let prompt = "";
    let sent = false;
    interactive.child.stdout!.on("data", chunk => {
      prompt += chunk;
      if (!sent && prompt.includes("(hidden): ")) {
        sent = true;
        interactive.child.stdin!.write(token + "\n");
      }
    });
    const { stdout, stderr } = await interactive;
    assert.ok(!stdout.includes(token) && !stderr.includes(token));
    assert.ok(stdout.includes('"authenticated":true'));
  });

  await t.test("named init isolates a new app and configures a public shadcn consumer", async () => {
    assert.equal((await execute(milk, ["--version"], { env, cwd: root })).stdout.trim(), "1.10.1");
    const parent = join(root, "parent");
    mkdirSync(parent);
    writeFileSync(join(parent, "milk.yaml"), "unrelated");
    writeFileSync(join(parent, "AGENTS.md"), "parent instructions");
    const result = await run(parent, ["init", "mon-app"]);
    assert.equal(result.directory, "mon-app");
    assert.deepEqual(readdirSync(parent).sort(), ["AGENTS.md", "milk.yaml", "mon-app"]);
    assert.equal(read(join(parent, "milk.yaml")), "unrelated");
    assert.equal(read(join(parent, "AGENTS.md")), "parent instructions");
    const app = join(parent, "mon-app");
    assert.match(read(join(app, ".gitignore")), /\.milk\//);
    assert.match(read(join(app, "web/index.html")), /Bienvenue/);
    await run(parent, ["init", "mon-app"], { error: "EXISTS" });
    await run(parent, ["init", "bad", "--frontend", "../outside"], { error: "INVALID_MANIFEST" });
    assert.ok(!existsSync(join(parent, "bad")));
    await run(parent, ["init", "consumer", "--registry", origin]);
    const consumer = join(parent, "consumer");
    assert.equal(JSON.parse(read(join(consumer, "components.json"))).registries["@milk"], origin + "/r/{name}.json");
    assert.deepEqual(JSON.parse(read(join(consumer, "jsconfig.json"))).compilerOptions.paths["@/*"], ["./src/*"]);
    assert.ok(existsSync(join(consumer, "src/index.css")));
    assert.ok(JSON.parse(read(join(consumer, "package.json"))).private);
  });

  await t.test("help, usage errors and the guide lead to the next command", async () => {
    const plain = async (...args: string[]) => (await execute(milk, args, { env, cwd: root })).stdout;
    assert.match(await plain(), /Commands:[^]*status[^]*milk deploy --preview --json/);
    assert.match(await plain("deploy", "--help"), /--dry-run[^]*Global Options:[^]*--json/);
    assert.equal((await plain("guide")).trim(), (await run(root, ["guide"])).guide.trim());
    for (const [args, message] of [
      [["deploy", "--dryrun"], /'--dryrun'.*--dry-run.*milk deploy --help/],
      [["stats"], /'stats'.*status.*milk --help/],
      [["promote"], /'revision'.*milk promote --help/],
      [["login", "--token=" + "x".repeat(30)], /'--token'\. Run milk login --help/],
    ] as const) {
      const { error } = await run(root, [...args], { error: "USAGE" });
      assert.match(error.message, message);
      assert.ok(!error.message.includes("xxx"));
    }
  });

  await t.test("init publishes the existing app, never a starter in its place", async () => {
    const parent = join(root, "Équipe Produit");
    mkdirSync(parent);
    assert.equal((await run(parent, ["init"])).slug, "equipe-produit");
    assert.equal(read(join(parent, "AGENTS.md")).trim(), (await run(root, ["guide"])).guide.trim());
    const nested = join(parent, "web/pages");
    mkdirSync(nested);
    const inside = await run(nested, ["init"], { error: "NESTED_PROJECT" });
    assert.ok(inside.error.message.includes(parent));
    const elsewhere = await run(nested, ["types"], { error: "NO_PROJECT" });
    assert.ok(elsewhere.error.message.includes(parent));
    assert.equal((await run(nested, ["init", "--here"])).slug, "pages");
    const invalid = await run(root, ["init", "Équipe Produit"], { error: "INVALID_SLUG" });
    assert.match(invalid.error.message, /equipe-produit/);

    const site = join(root, "site");
    mkdirSync(join(site, "public"), { recursive: true });
    writeFileSync(join(site, "index.html"), "<h1>Existing</h1>");
    assert.match((await run(site, ["init"], { error: "FRONTEND_REQUIRED" })).error.message, /web\/.*index\.html/);
    writeFileSync(join(site, "public/index.html"), "<h1>Existing</h1>");
    assert.match((await run(site, ["init"], { error: "FRONTEND_REQUIRED" })).error.message, /--frontend public/);
    writeFileSync(join(site, "package.json"), JSON.stringify({ scripts: { build: "next build" } }));
    assert.match((await run(site, ["init"], { error: "FRONTEND_REQUIRED" })).error.message, /build step/);
    assert.ok(!existsSync(join(site, "milk.yaml")) && !existsSync(join(site, "web")));
    writeFileSync(join(site, "vite.config.ts"), "export default {}");
    writeFileSync(join(site, "tsconfig.json"), "{}");
    const vite = await run(site, ["init", "--registry", origin]);
    assert.equal(vite.frontend, "dist");
    assert.match(vite.notes.join(), /base: "\.\/".*vite\.config\.ts.*"allowJs": true.*tsconfig\.json/);
    assert.equal(JSON.parse(read(join(site, "components.json"))).tsx, true);
    assert.match((await run(site, ["deploy", "--dry-run"], { error: "MISSING_FRONTEND" })).error.message, /npm run build/);
  });

  await t.test("check runs offline, retains structured failures, and can fail CI on warnings", async () => {
    const folder = join(root, "local-check");
    const page = join(folder, "web/index.html");
    const vars = { MILK_ORIGIN: "https://offline.invalid" };
    mkdirSync(join(folder, "web"), { recursive: true });
    writeFileSync(join(folder, "milk.yaml"), "app: local-check\nfrontend: web\n");
    writeFileSync(page, '<script type=module>import {chart} from "./chart.js"</script>');
    writeFileSync(join(folder, "web/chart.js"), "export const graph = 1");
    const failure = await run(folder, ["check"], { vars, error: "CHECKS_FAILED" });
    assert.equal(failure.canPublish, false);
    assert.equal(failure.diagnostics[0].code, "MISSING_EXPORT");
    assert.equal((await run(folder, ["deploy", "--dry-run"], { vars })).canPublish, false);
    writeFileSync(join(folder, "web/chart.js"), "export const chart = 1;");
    writeFileSync(page, '<script type=module>import {chart} from "./chart.js"; localStorage.clear()</script>');
    assert.equal((await run(folder, ["check"], { vars })).canPublish, true);
    const warning = await run(folder, ["check", "--strict"], { vars, error: "CHECKS_FAILED" });
    assert.equal(warning.diagnostics[0].code, "BROWSER_STORAGE");
    assert.equal(warning.canPublish, true);
    writeFileSync(page, "<h1>Bonjour</h1>");
    const clean = await run(folder, ["check", "--strict"], { vars });
    assert.equal(clean.canPublish, true);
    assert.equal(clean.assetCount, 2);
    assert.ok(clean.assetBytes > 0);
    assert.deepEqual(clean.diagnostics, []);
    assert.deepEqual(readdirSync(folder).sort(), ["milk.yaml", "web"]);
  });

  await t.test("discover a shared operation and generate typed calls, keeping offline access unknown", async () => {
    const dir = join(root, "shared-metrics");
    const manifest = { app: "shared-metrics", frontend: "web" };
    const vars = { MILK_ORIGIN: origin };
    mkdirSync(join(dir, "web"), { recursive: true });
    writeFileSync(join(dir, "milk.yaml"), JSON.stringify(manifest));
    const { offers } = await run(dir, ["exchanges"], { vars });
    assert.equal(offers[0].definition.operation, "revenue");
    writeFileSync(join(dir, "milk.yaml"), JSON.stringify({ ...manifest, services: { imports: { sales: offers[0].definition } } }));
    const html = '<script src="/sdk.js"></script><script type=module>await milk.apps.call("sales")</script>';
    writeFileSync(join(dir, "web/index.html"), html);
    await run(dir, ["types"]);
    const code = read(join(dir, "milk/client.ts"));
    assert.match(code, /call\(name: "sales"/);
    assert.ok(!code.includes(offers[0].definition.contract));
    for (const command of [["check", "--strict"], ["deploy", "--dry-run"]]) {
      const result = await run(dir, command, { vars });
      assert.equal(result.codeValid, true);
      assert.equal(result.canPublish, false);
      assert.equal(result.access, "unknown");
    }
    writeFileSync(join(dir, "web/index.html"), html.replace("sales", "unshared"));
    const invalid = await run(dir, ["check"], { vars, error: "CHECKS_FAILED" });
    assert.equal(invalid.diagnostics[0].code, "UNDECLARED_APP");
  });

  await t.test("ships five offline skills and a token-free private Codex marketplace without overwriting local work", async () => {
    const dir = join(root, "agent-guides");
    mkdirSync(dir);
    const catalog = await run(dir, ["skills"]);
    assert.equal(catalog.skills.length, 5);
    const design = await run(dir, ["skills", "milk-design"]);
    assert.match(design.content, /shadcn/);
    assert.equal((await run(dir, ["skills", "--project", "codex"])).added.length, 5);
    assert.deepEqual((await run(dir, ["skills", "--project", "codex"])).added, []);
    const local = join(dir, ".agents/skills/milk-design/SKILL.md");
    assert.equal(read(local), design.content);
    writeFileSync(local, "ma direction artistique");
    await run(dir, ["skills", "--project", "codex"], { error: "EXISTS" });
    assert.equal(read(local), "ma direction artistique");
    const plugin = ["skills", "--codex", ".milk/codex", "--origin", origin];
    assert.equal((await run(dir, plugin)).added.length, 8);
    const base = join(dir, ".milk/codex/plugins/milk");
    assert.equal(read(join(base, "skills/milk-design/SKILL.md")), design.content);
    assert.deepEqual(JSON.parse(read(join(base, ".mcp.json"))).mcpServers.milk, {
      type: "http", url: origin + "/mcp", bearer_token_env_var: "MILK_TOKEN",
    });
    await run(dir, [...plugin.slice(0, -1), "https://user@example.com"], { error: "INVALID_ORIGIN" });
  });

  await t.test("init discovers a model and connected checks preview additive migrations and reject incompatible ones", async () => {
    const dir = join(root, "typed-model");
    const vars = { MILK_ORIGIN: origin };
    mkdirSync(join(dir, "milk"), { recursive: true });
    const model = join(dir, "milk/schema.ts");
    const write = (type: string) => writeFileSync(model, 'export default { tables: { history: { visibility:"report", columns:{ count:"' +
      type + '", title:"text" } } } } as const;');
    write("number");
    await run(dir, ["init", "sample", "--here"]);
    assert.match(read(join(dir, "milk.yaml")), /milk\/schema\.ts/);
    assert.equal((await run(dir, ["check"])).migration.status, "unchecked");
    assert.deepEqual((await run(dir, ["check", "--connected"], { vars })).migration.add, ["history.title text"]);
    await run(dir, ["types"]);
    assert.match(read(join(dir, "milk/client.ts")), /describe\(\)/);
    write("text");
    const refused = await run(dir, ["check", "--connected"], { vars, error: "CHECKS_FAILED" });
    assert.equal(refused.canPublish, false);
    assert.equal(refused.migration.status, "incompatible");
    assert.equal(refused.diagnostics.at(-1).code, "INCOMPATIBLE_SCHEMA");
    writeFileSync(model, 'export default { tables: doSomething() };');
    assert.match((await run(dir, ["check"], { error: "INVALID_SCHEMA" })).error.message, /milk\/schema.ts:1/);
  });

  await t.test("connected types use the declared action inputs without connection settings", async () => {
    const dir = join(root, "typed-api");
    mkdirSync(dir);
    writeFileSync(join(dir, "milk.yaml"), "app: custom-types\nfrontend: web\nservices:\n  api: [alerter]\n");
    await run(dir, ["types", "--connected"], { vars: { MILK_ORIGIN: origin } });
    const output = read(join(dir, "milk/client.ts"));
    assert.match(output, /name: "alerter", input: \{ "text": string \}/);
    assert.doesNotMatch(output, /Team channel|Not part of generated/);
  });

  await t.test("connected checks validate a scheduled API and omit it from the interactive SDK", async () => {
    const dir = join(root, "typed-schedule");
    mkdirSync(join(dir, "web"), { recursive: true });
    const vars = { MILK_ORIGIN: origin };
    const write = (method: string) => writeFileSync(join(dir, "milk.yaml"), JSON.stringify({
      app: "sample", frontend: "web", services: { database: { schema: "schema.yaml" }, api: ["stats"],
        jobs: { hourly: { cron: "0 * * * *", action: { type: "api_snapshot", method, input: { path: "/stats" },
          api: "stats", table: "history", fields: { count: "count" } } } } },
    }));
    writeFileSync(join(dir, "schema.yaml"), "tables:\n  history: {visibility: report, columns: {count: number}}\n");
    writeFileSync(join(dir, "web/index.html"), "<h1>Dashboard</h1>");
    write("GET");
    assert.equal((await run(dir, ["check", "--connected"], { vars })).codeValid, true);
    await run(dir, ["types", "--connected"], { vars });
    assert.doesNotMatch(read(join(dir, "milk/client.ts")), /name: "stats"/);
    write("POST");
    const result = await run(dir, ["check", "--connected"], { vars, error: "CHECKS_FAILED" });
    assert.ok(result.diagnostics.some((d: { code: string; message: string }) =>
      d.code === "INVALID_JOB" && d.message.includes("match GET")));
    const script = (code: string, method = "GET") => {
      const source = { type: "api", api: "stats", method, input: { path: "/stats" } };
      const action = { type: "script", source, table: "history", code };
      writeFileSync(join(dir, "milk.yaml"), JSON.stringify({ app: "sample", frontend: "web", services: {
        database: { schema: "schema.yaml" }, api: ["stats"], jobs: { hourly: { cron: "0 * * * *", action } },
      } }));
    };
    script("return { count: data.items.length };");
    assert.equal((await run(dir, ["check", "--connected"], { vars })).codeValid, true);
    script("const rowsFound = data.items;\nreturn { count: ;");
    const broken = await run(dir, ["check"], { vars, error: "CHECKS_FAILED" });
    assert.equal(broken.diagnostics[0].code, "INVALID_JOB");
    assert.match(broken.diagnostics[0].message, /hourly.*line 2/);
    script("return { count: data.items.length };", "POST");
    const mismatch = await run(dir, ["check", "--connected"], { vars, error: "CHECKS_FAILED" });
    assert.match(mismatch.diagnostics[0].message, /match GET/);
  });

  await t.test("default selection roundtrips every unmodified pilot", async () => {
    for (const slug of ["conges", "dejeuner", "stock", "pistes", "signal", "point-du-matin", "comptoir", "tresorerie"]) {
      const original = resolve("examples", slug);
      const work = join(root, "work-" + slug);
      cpSync(original, work, { recursive: true });
      const result = await run(work, ["deploy"]);
      assert.equal(result.version, 1);
      assert.equal(result.preview, false);
      const checkout = await run(root, ["checkout", result.url]);
      assert.equal(checkout.directory, slug);
      const copy = join(root, slug);
      assert.match(read(join(copy, ".gitignore")), /\.milk\//);
      const payload = requests.at(-1)!;
      const expected = readdirSync(original, { recursive: true, encoding: "utf8" })
        .filter(path => statSync(join(original, path)).isFile()).sort();
      assert.deepEqual(Object.keys(payload.source).sort(), expected);
      for (const path of expected) {
        assert.deepEqual(readFileSync(join(copy, path)), readFileSync(join(original, path)));
        if (path.startsWith("web/")) assert.equal(payload.assets[path.slice(4)], payload.source[path]);
      }
      const preview = await run(copy, ["deploy", "--preview"]);
      assert.equal(preview.url, result.url + "/preview/candidate");
      assert.deepEqual(requests.at(-1)!.source, payload.source);
      await run(copy, ["types"]);
      if (slug === "point-du-matin") {
        assert.match(read(join(copy, "milk/client.ts")), /crispy_find_tenders/);
        assert.match(read(join(copy, "milk/client.ts")), /"notes"/);
      }
    }
  });

  await t.test("allow symlink ancestors above configuration and checkout roots only", async () => {
    const physical = join(root, "physical");
    const alias = join(root, "alias");
    mkdirSync(physical);
    symlinkSync(physical, alias);
    const vars = { XDG_CONFIG_HOME: join(alias, "config") };
    const login = ["login", origin, "--token-stdin"];
    await run(root, login, { input: token, vars });
    const store = join(physical, "config/milk");
    assert.equal(statSync(join(store, "current.json")).mode & 0o777, 0o600);
    const target = join(alias, "nested/project");
    const checkout = ["checkout", origin + "/apps/signal", "--into", target];
    assert.equal((await run(root, checkout, { vars })).directory, target);
    assert.ok(existsSync(join(physical, "nested/project/milk.yaml")));
    await run(target, ["deploy", "--dry-run"], { vars });

    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "unchanged"), "untouched");
    const linkedTarget = join(alias, "destination");
    symlinkSync(outside, linkedTarget);
    await run(root, ["checkout", origin + "/apps/signal", "--into", linkedTarget], { vars, error: "UNSAFE_PATH" });
    symlinkSync(outside, join(target, "src"));
    await run(target, ["deploy", "--dry-run", "--source", "src/unchanged"], { vars, error: "UNSAFE_PATH" });
    await run(target, ["checkout", origin + "/apps/signal", "--into", "src/subdir"], { vars, error: "UNSAFE_PATH" });
    symlinkSync(join(outside, "unchanged"), join(target, ".milk/artifact.json"));
    await run(target, ["deploy", "--dry-run", "--artifact", "--source", "web"], { vars, error: "UNSAFE_PATH" });

    const alternate = join(alias, "alternate");
    mkdirSync(alternate);
    symlinkSync(outside, join(alternate, "milk"));
    const unsafe = { XDG_CONFIG_HOME: alternate };
    await run(root, login, { input: token, vars: unsafe, error: "UNSAFE_PATH" });
    await run(root, ["checkout", origin + "/apps/signal", "--into", "blocked"], { vars: unsafe, error: "UNSAFE_PATH" });
    const pointer = join(store, "current.json");
    unlinkSync(pointer);
    symlinkSync(join(outside, "unchanged"), pointer);
    await run(root, login, { input: token, vars, error: "UNSAFE_PATH" });
    assert.deepEqual(readdirSync(outside), ["unchanged"]);
    assert.equal(read(join(outside, "unchanged")), "untouched");
  });

  await t.test("typed fields and runtime references survive dry run and publisher validation", async () => {
    await run(root, ["init", "type-check"]);
    const app = join(root, "type-check");
    mkdirSync(join(app, "src"));
    const files = {
      "src/types.ts": "interface Login {\n  password: string;\n  token: string;\n}\n",
      "src/runtime.ts": "token = currentToken;\npassword = fields.password;\n" +
        "token=currentSessionAccessToken\n" +
        'const auth = {token:`${session.token}`, authorization:`Bearer ${getToken()}`};',
      "web/form.js": 'const fields={password:ke().min(1),token:wt.optional()};\n' +
        'const link=isCli?issued.token:`${location.origin}/join#token=${encodeURIComponent(issued.token)}`;',
    };
    for (const [path, text] of Object.entries(files)) writeFileSync(join(app, path), text);
    const dry = await run(app, ["deploy", "--dry-run", "--artifact"]);
    const { input } = validateArchive(JSON.parse(read(join(app, dry.artifact))));
    for (const [path, text] of Object.entries(files)) {
      assert.equal(input.source[path], Buffer.from(text).toString("base64"));
    }
    assert.equal(input.assets["form.js"], input.source["web/form.js"]);

    for (const [path, text] of [
      ["src/leak.ts", 'token = "example";'],
      ["src/leak.ts", "password = 123456;"],
      ["src/leak.ts", 'token = `${"a\\"b"}`;'],
      ["src/leak.ts", 'token = `example`;'],
      ["src/leak.ts", 'token = `\\${escaped}`;'],
      ["src/leak.ts", "token=" + "x".repeat(24)],
      ["src/leak.ts", "export API_KEY=example"],
      ["src/settings.yaml", "password: example"],
      ["src/settings.yaml", "config: {password: example}"],
      ["src/settings.yaml", "- token: example"],
      ["web/leak.js", 'const link="/join#token=' + "x".repeat(24) + '";'],
    ]) {
      writeFileSync(join(app, path), text);
      await run(app, ["deploy", "--dry-run"], { error: "SECRET" });
      unlinkSync(join(app, path));
    }
  });

  await t.test("Vite relative assets and compiled password form expressions", async () => {
    const app = join(root, "vite");
    mkdirSync(join(app, "src"), { recursive: true });

    writeFileSync(join(app, "index.html"), '<script type="module" src="./src/main.js"></script>');
    writeFileSync(join(app, "src/main.js"),
      'window.field={autoComplete:window.create?"new-password":"current-password"};');
    const original = read(join(app, "index.html"));
    writeFileSync(join(app, ".gitignore"), "dist/\n");
    const initialized = await run(app, ["init", "--frontend", "dist/"]);
    assert.equal(initialized.slug, "vite");
    assert.equal(initialized.directory, ".");
    assert.equal(initialized.frontend, "dist/");
    assert.equal(read(join(app, "index.html")), original);
    assert.equal(read(join(app, ".gitignore")), "dist/\n");
    assert.equal(read(join(app, ".milk/.gitignore")), "*\n");
    assert.ok(!existsSync(join(app, "web")));
    await buildVite({ root: app, base: "./", configFile: false, logLevel: "silent" });
    assert.match(read(join(app, "dist/index.html")), /src="\.\/assets\//);
    writeFileSync(join(app, "dist/form.js"), 'const field={autoComplete:e?"new-password":"current-password"};');
    const dry = await run(app, ["deploy", "--dry-run", "--artifact"]);
    assert.ok(dry.assets.includes("form.js"));
    assert.ok(dry.source.includes("src/main.js"));
    assert.ok(!dry.source.some((path: string) => path.startsWith("dist/")));
    routes.deploy.input.parse(JSON.parse(read(join(app, dry.artifact))));
    await run(app, ["deploy", "--dry-run", "--artifact"], { error: "EXISTS" });
    writeFileSync(join(app, "dist/form.js"), 'const field={password:"synthetic-value"};');
    await run(app, ["deploy", "--dry-run"], { error: "SECRET" });
  });

  await t.test("nested static frontend survives publish, checkout, edits and a second deployment without adjacent projects", async () => {
    const app = join(root, "nested");
    await run(root, ["init", "nested", "--frontend", "client/site"]);
    const html = '<script src="/sdk.js"></script><script src="./page.js"></script>';
    mkdirSync(join(app, "client/site"), { recursive: true });
    writeFileSync(join(app, "client/site/index.html"), html);
    writeFileSync(join(app, "client/site/page.js"), "document.title = 'First'");
    writeFileSync(join(app, "client/another-app.js"), "// unrelated");
    await run(app, ["check", "--strict"]);
    const result = await run(app, ["deploy"]);
    assert.ok(!Object.hasOwn(requests.at(-1)!.source, "client/another-app.js"));
    const copy = join(root, "nested-copy");
    await run(root, ["checkout", result.url, "--into", copy]);
    assert.equal(read(join(copy, "client/site/index.html")), html);
    writeFileSync(join(copy, "client/site/page.js"), "document.title = 'Second'");
    await run(copy, ["deploy", "--preview"]);
    assert.equal(requests.at(-1)!.source["client/site/page.js"], Buffer.from("document.title = 'Second'").toString("base64"));
    await run(copy, ["deploy", "--dry-run", "--source", "AGENTS.md"], { error: "MISSING_SOURCE" });
  });

  await t.test("supported binaries survive Vite build, checkout and preview byte for byte", async () => {
    const app = join(root, "media");
    await run(root, ["init", "media", "--frontend", "dist"]);
    mkdirSync(join(app, "src"));
    mkdirSync(join(app, "public"));
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aXkAAAAASUVORK5CYII=", "base64");
    const font = Buffer.from("wOF2\0fixture");
    writeFileSync(join(app, "index.html"), '<script type="module" src="./src/main.js"></script>');
    writeFileSync(join(app, "src/main.js"), 'import image from "./dot.png"; window.image = image;');
    writeFileSync(join(app, "src/dot.png"), png);
    writeFileSync(join(app, "public/body.woff2"), font);
    writeFileSync(join(app, "public/mark.svg"), "<svg/>");
    await buildVite({ root: app, base: "./", configFile: false, logLevel: "silent", build: { assetsInlineLimit: 0 } });

    const dry = await run(app, ["deploy", "--dry-run", "--artifact"]);
    assert.equal(dry.skippedBinaryAssets, undefined);
    const payload = routes.deploy.input.parse(JSON.parse(read(join(app, dry.artifact))));
    assert.ok(Object.hasOwn(payload.source, "public/mark.svg"));
    assert.equal(payload.assets["body.woff2"], font.toString("base64"));
    assert.ok(Object.values(payload.assets).includes(png.toString("base64")));
    const result = await run(app, ["deploy"]);
    assert.equal(result.skippedBinaryAssets, undefined);
    assert.deepEqual(requests.at(-1), payload);
    const copy = join(root, "media-copy");
    await run(root, ["checkout", result.url, "--into", copy]);
    assert.deepEqual(readFileSync(join(copy, "src/dot.png")), png);
    assert.deepEqual(readFileSync(join(copy, "public/body.woff2")), font);
    await buildVite({ root: copy, base: "./", configFile: false, logLevel: "silent", build: { assetsInlineLimit: 0 } });
    await run(copy, ["deploy", "--preview"]);
    assert.deepEqual(requests.at(-1)!.source, payload.source);
    assert.deepEqual(requests.at(-1)!.assets, payload.assets);
    const explicit = await run(app, ["deploy", "--dry-run", "--source", "src", "public"]);
    assert.ok(explicit.source.includes("src/dot.png"));
    assert.ok(explicit.source.includes("public/body.woff2"));
    const original = read(join(app, "milk.yaml"));
    writeFileSync(join(app, "milk.yaml"), original + "design: src/dot.png\n");
    const required = await run(app, ["deploy", "--dry-run", "--source", "index.html"]);
    assert.ok(required.source.includes("src/dot.png"));
    writeFileSync(join(app, "src/dot.png"), font);
    await run(app, ["deploy", "--dry-run"], { error: "BINARY_SOURCE" });
  });

  await t.test("publisher signatures require matching extensions and never bypass credential checks", async () => {
    await run(root, ["init", "static-media"]);
    const web = join(root, "static-media");
    const signatures = {
      PNG: "89504e470d0a1a0a", jpg: "ffd8ff", jpeg: "ffd8ff", gif: "47494638",
      webp: "524946460400000057454250", woff: "774f4646", woff2: "774f4632",
      wasm: "0061736d01000000", ico: "00000100",
    };
    for (const [ext, magic] of Object.entries(signatures)) {
      writeFileSync(join(web, "web/item." + ext), Buffer.from(magic + "00ff", "hex"));
    }
    const result = await run(web, ["deploy"]);
    const payload = requests.at(-1)!;
    await run(root, ["checkout", result.url, "--into", "static-copy"]);
    for (const ext of Object.keys(signatures)) {
      const name = "item." + ext;
      const bytes = readFileSync(join(web, "web", name));
      assert.equal(payload.assets[name], bytes.toString("base64"));
      assert.equal(payload.source["web/" + name], payload.assets[name]);
      assert.deepEqual(readFileSync(join(root, "static-copy/web", name)), bytes);
    }
    const file = join(web, "web/item.PNG");
    const png = readFileSync(file);
    writeFileSync(file, Buffer.from("89504e470d0a00", "hex"));
    await run(web, ["deploy", "--dry-run"], { error: "BINARY_SOURCE" });
    writeFileSync(file, png);
    mkdirSync(join(web, "src"));
    const local = join(web, "src/item.png");
    const leak = Buffer.concat([png, Buffer.from('{"password":"synthetic"}')]);
    writeFileSync(local, leak);
    await run(web, ["deploy", "--dry-run"], { error: "SECRET" });
    unlinkSync(local);
    writeFileSync(file, leak);
    await run(web, ["deploy", "--dry-run"], { error: "SECRET" });
    checkoutOverride = { ...apps.get("static-media"), source: { ...payload.source, "src/item.png": leak.toString("base64") } };
    await run(root, ["checkout", result.url, "--into", "unsafe-media"], { error: "SECRET" });
    assert.ok(!existsSync(join(root, "unsafe-media")));
    checkoutOverride = undefined;
  });

  await t.test("unsupported optional binary media still produce actionable warnings", async () => {
    await run(root, ["init", "extra-media"]);
    const app = join(root, "extra-media");
    writeFileSync(join(app, "web/movie.mp4"), Buffer.from([0, 255]));
    const dry = await run(app, ["deploy", "--dry-run"]);
    assert.deepEqual(dry.skippedBinaryAssets, ["web/movie.mp4"]);
    assert.match(dry.warnings[0], /checkout.*UTF-8.*dist/);
    assert.ok(dry.assets.includes("movie.mp4"));
    assert.ok(!dry.source.includes("web/movie.mp4"));
    await run(app, ["deploy", "--dry-run", "--source", "web"], { error: "BINARY_SOURCE" });
    const result = await run(app, ["deploy"]);
    assert.deepEqual(result.skippedBinaryAssets, dry.skippedBinaryAssets);
  });

  await t.test("common optional media are reported, while text and frontend bytes survive", async () => {
    await run(root, ["init", "mixed-media"]);
    const app = join(root, "mixed-media");
    mkdirSync(join(app, "src/photos"), { recursive: true });
    mkdirSync(join(app, "public"));
    const media = ["public/guide.PDF", "public/music.m4a", "src/photos/one.heic",
      "src/photos/two.tif", "src/photos/three.TIFF", "web/clip.MOV"];
    const bytes = Buffer.from([0, 255, 1]);
    for (const path of media) writeFileSync(join(app, path), bytes);
    writeFileSync(join(app, "src/text.pdf"), "editable text");
    const dry = await run(app, ["deploy", "--dry-run"]);
    assert.deepEqual(dry.skippedBinaryAssets.slice().sort(), media.slice().sort());
    const result = await run(app, ["deploy"]);
    assert.deepEqual(result.skippedBinaryAssets, dry.skippedBinaryAssets);
    const { source, assets } = requests.at(-1)!;
    for (const path of media) assert.ok(!Object.hasOwn(source, path));
    assert.equal(source["src/text.pdf"], Buffer.from("editable text").toString("base64"));
    assert.equal(assets["clip.MOV"], bytes.toString("base64"));
    // At exactly the limit even skipped bytes still undergo credential checks.
    const secret = Buffer.from('{"password":"synthetic"}');
    writeFileSync(join(app, "public/guide.PDF"), Buffer.concat([Buffer.alloc(MAX_FILE_BYTES - secret.length), secret]));
    await run(app, ["deploy", "--dry-run"], { error: "SECRET" });
  });

  await t.test("only optional source media can bypass the per-file limit by omission", async () => {
    await run(root, ["init", "large-media"]);
    const app = join(root, "large-media");
    mkdirSync(join(app, "src"));
    const movie = join(app, "src/movie.mp4");
    writeFileSync(movie, Buffer.from([0, 255]));
    truncateSync(movie, 64 * 1024 * 1024); // Sparse source-only media.
    const dry = await run(app, ["deploy", "--dry-run", "--artifact"]);
    assert.deepEqual(dry.skippedBinaryAssets, ["src/movie.mp4"]);
    assert.ok(!Object.hasOwn(JSON.parse(read(join(app, dry.artifact))).source, "src/movie.mp4"));
    const result = await run(app, ["deploy"]);
    assert.deepEqual(result.skippedBinaryAssets, dry.skippedBinaryAssets);
    assert.ok(!Object.hasOwn(requests.at(-1)!.source, "src/movie.mp4"));
    await run(app, ["deploy", "--dry-run", "--source", "src"], { error: "LIMIT" });
    const manifest = read(join(app, "milk.yaml"));
    writeFileSync(join(app, "milk.yaml"), manifest + "design: src/movie.mp4\n");
    await run(app, ["deploy", "--dry-run"], { error: "LIMIT" });
    writeFileSync(join(app, "milk.yaml"), manifest);
    const linked = join(app, "src/alias.mov");
    symlinkSync(movie, linked);
    await run(app, ["deploy", "--dry-run"], { error: "UNSAFE_PATH" });
    unlinkSync(linked);
    linkSync(movie, linked);
    await run(app, ["deploy", "--dry-run"], { error: "UNSAFE_PATH" });
    unlinkSync(linked);
    for (const file of ["web/clip.mov", "src/image.png", "src/other.bin"]) {
      const path = join(app, file);
      writeFileSync(path, Buffer.from("89504e470d0a1a0a", "hex"));
      truncateSync(path, MAX_FILE_BYTES + 1);
      await run(app, ["deploy", "--dry-run"], { error: "LIMIT" });
      unlinkSync(path);
    }
  });

  await t.test("editable UTF-8 follows publisher control-byte boundaries", async () => {
    await run(root, ["init", "controls"]);
    const app = join(root, "controls");
    mkdirSync(join(app, "src"));
    const path = join(app, "src/text.txt");
    writeFileSync(path, "Été\t\n\f\r");
    const dry = await run(app, ["deploy", "--dry-run"]);
    assert.ok(dry.source.includes("src/text.txt"));
    for (const control of [0x00, 0x08, 0x0b, 0x0e, 0x1f]) {
      writeFileSync(path, "Été" + String.fromCharCode(control));
      await run(app, ["deploy", "--dry-run"], { error: "BINARY_SOURCE" });
    }
  });

  const work = join(root, "author");
  mkdirSync(work);
  const path = (name: string) => join(work, name);
  await t.test("safe init, registry merge, Git-free dry run, lockfile and copied UI", async () => {
    writeFileSync(path("components.json"), JSON.stringify({ style: "custom", registries: { "@team": "existing" } }));
    writeFileSync(path("AGENTS.md"), "local instructions");
    await run(work, ["init", "sample", "--here", "--design", "--registry", origin]);
    const config = JSON.parse(read(path("components.json")));
    assert.deepEqual(config, { style: "custom", registries: { "@team": "existing", "@milk": origin + "/r/{name}.json" } });
    assert.equal(read(path("AGENTS.md")), "local instructions");
    assert.match(read(path("web/index.html")), /Bienvenue/);
    writeFileSync(path("web/index.html"), "custom");
    await run(work, ["init", "sample", "--here", "--registry", "https://other.example.org"], { error: "REGISTRY_EXISTS" });
    await run(work, ["init"]);
    assert.equal(read(path("web/index.html")), "custom");
    mkdirSync(path("src/milk-ui"), { recursive: true });
    cpSync("examples/registry/src/brief.js", path("src/milk-ui/brief.js"));
    writeFileSync(path("package-lock.json"), "{}");
    writeFileSync(path("package.json"), JSON.stringify({ scripts: { build: "exit 1" } }));
    for (const name of [".env", "src/.env.local", "web/.env", "web/client.key", "unrelated.txt"]) {
      writeFileSync(path(name), "excluded");
    }
    const dry = await run(work, ["deploy", "--dry-run"]);
    assert.deepEqual(dry.assets, ["index.html"]);
    assert.ok(dry.source.includes("src/milk-ui/brief.js"));
    assert.ok(dry.source.includes("package-lock.json"));
    assert.ok(!dry.source.some((file: string) => /env|unrelated|client.key/.test(file)));
    const limited = await run(work, ["deploy", "--dry-run", "--source", "unrelated.txt"]);
    assert.ok(limited.source.includes("unrelated.txt") && !limited.source.includes("src/milk-ui/brief.js"));
    await run(work, ["link", origin]);
    await run(work, ["deploy", "--preview"], { error: "CHECKOUT_REQUIRED" });
    await run(work, ["deploy"], { vars: { MILK_TOKEN: token, MILK_ORIGIN: origin, XDG_CONFIG_HOME: join(root, "empty") } });
    await run(work, ["deploy"], { error: "PREVIEW_REQUIRED" });
  });

  await t.test("checkout, edit, preview, permission failure, owner actions and stale base", async () => {
    const url = origin + "/apps/sample";
    const edit = join(root, "edit");
    await run(root, ["checkout", url, "--into", "edit"]);
    assert.equal((await run(edit, ["share"])).access, "private");
    sharing = "password";
    assert.equal((await run(root, ["share", "sample"])).card, null);
    const locked = await run(root, ["share", "https://app.example.org"]);
    assert.equal(locked.access, "password");
    assert.equal(locked.card, null);
    assert.ok(!("freshUrl" in locked));
    await run(root, ["share", "https://missing.example.org"], { error: "NOT_FOUND" });
    await run(root, ["share", "https://app.example.org/?code=synthetic"], { error: "INVALID_URL" });
    await run(root, ["share", "https://user@app.example.org"], { error: "INVALID_URL" });
    await run(root, ["share", url + "?v=1&token=synthetic"], { error: "INVALID_URL" });
    await run(root, ["share", url + "/preview/candidate"], { error: "DRAFT_ONLY" });
    await run(root, ["share", "https://other.example.org/apps/sample"], { error: "WRONG_SERVER" });
    assert.equal(anonymous.length, 0);
    sharing = "public";
    const shared = await run(root, ["share", url]);
    assert.deepEqual(shared.card, { title: "Sales summary", description: "Activity", artwork: "custom",
      image: origin + "/share/sample/" + picture });
    assert.deepEqual(anonymous, ["GET", "HEAD"]);
    assert.equal(shared.freshUrl, url + "?v=1");
    const domain = await run(root, ["share", "https://APP.example.org/"]);
    assert.deepEqual(domain, { ...shared, alias: "https://app.example.org" });
    assert.deepEqual(await run(root, ["share", shared.freshUrl]), shared);
    assert.deepEqual(await run(root, ["share", url + "#"]), shared);
    assert.deepEqual(await run(root, ["share", url + "?visiteur"]), shared);
    sharing = "private";
    const tasks = await run(edit, ["jobs"]);
    assert.equal(tasks.jobs[0].definition.cron, "0 * * * *");
    assert.equal(tasks.actions[0].execution, "scheduled");
    assert.equal(tasks.studio, origin + "/studio/sample#taches");
    assert.deepEqual(tasks.missing, ["stats"]);
    assert.deepEqual(await run(root, ["jobs", url]), tasks);
    assert.deepEqual(await run(root, ["jobs", "sample"]), tasks);
    assert.deepEqual(tasks.tests, [{ name: "sync_stats", status: "untested" }]);
    const jobPreview = await run(root, ["jobs", url + "/preview/candidate"]);
    assert.equal(jobPreview.draft, true);
    await run(root, ["jobs", "sample", "--enable", "sync_stats", "unknown"], { error: "UNKNOWN_JOB" });
    await run(root, ["jobs", "sample", "--enable", "sync_stats", "--if-version", "0"], { error: "VERSION_CONFLICT" });
    await run(root, ["jobs", url + "/preview/candidate", "--enable", "sum"], { error: "DRAFT_ONLY" });
    assert.equal(planned, false);
    const enabled = await run(root, ["jobs", "sample", "--enable", "sync_stats", "--if-version", "1"]);
    assert.equal(enabled.schedules[0].nextRun, "2030-01-01T10:00:00.000Z");
    const paused = await run(root, ["jobs", "sample", "--disable", "sync_stats"]);
    assert.equal(paused.schedules[0].enabled, false);
    const tested = await run(root, ["jobs", url + "/preview/candidate", "--test", "sum"]);
    assert.equal(tested.test.status, "passed");
    assert.equal(tested.persisted, false);
    assert.ok(!JSON.stringify(tested).includes("stamp"));
    assert.deepEqual(jobPreview.missing, ["stats"]);
    assert.equal(jobPreview.jobs[0].definition.action.type, "script");
    assert.equal(jobPreview.tests[0].result.error, "JOB_FIELDS");
    assert.equal(jobPreview.studio, origin + "/studio/sample?revision=candidate#taches");
    const fresh = await run(edit, ["status"]);
    assert.deepEqual([fresh.published, fresh.role, fresh.version, fresh.upToDate], [true, "owner", 1, true]);
    assert.deepEqual(fresh.revisions.map((revision: { revisionId: string; state: string }) => [revision.revisionId, revision.state]),
      [["candidate", "preview"], ["original", "live"]]);
    assert.ok(!("problems" in fresh), "a server without this route still answers");
    problems = [{ revisionId: "original", message: "TypeError: x is not a function", file: "app.js", line: 3, count: 2, lastSeenAt: new Date().toISOString() }];
    assert.deepEqual((await run(edit, ["status"])).problems, problems);
    assert.equal(read(join(edit, "src/milk-ui/brief.js")), read(path("src/milk-ui/brief.js")));
    assert.ok(!read(join(edit, ".milk/link.json")).includes(token));
    writeFileSync(join(edit, "web/index.html"), "new version");
    await run(root, ["checkout", url, "--into", "edit"], { error: "EXISTS" });
    const wanted = url + "/preview/candidate";
    const occupied = await run(root, ["checkout", wanted, "--into", "edit"], { error: "EXISTS" });
    assert.ok(occupied.error.message.includes("milk checkout " + wanted + " --into sample-draft"));
    const preview = await run(edit, ["deploy", "--preview"]);
    assert.equal(preview.version, 1);
    assert.equal(requests.at(-1)!.assets["index.html"], Buffer.from("new version").toString("base64"));
    await run(edit, ["promote", "other-project"], { error: "UNKNOWN_REVISION" });
    denied = true;
    await run(edit, ["promote", preview.revisionId], { error: "FORBIDDEN" });
    denied = false;
    assert.equal((await run(edit, ["promote", preview.revisionId])).version, 2);
    const stale = await run(work, ["deploy", "--preview"], { error: "CONFLICT" });
    assert.ok(stale.error.message.includes("milk checkout " + url + " --into sample-live"));
    assert.equal((await run(work, ["status"])).upToDate, false);
    assert.equal((await run(edit, ["rollback", "original"])).version, 3);
    await run(edit, ["deploy", "--preview"], { error: "CHECKOUT_REQUIRED" });
  });

  await t.test("refuse unsafe inputs before writing or uploading", async () => {
    const count = requests.length;
    for (const source of ["../", ".env", ".", "/etc", "src/../web"]) {
      await run(work, ["deploy", "--preview", "--source", source], { error: "UNSAFE_PATH" });
    }
    symlinkSync("index.html", path("web/link"));
    await run(work, ["deploy", "--preview"], { error: "UNSAFE_PATH" });
    unlinkSync(path("web/link"));
    writeFileSync(path("web/leak.js"), 'const apiKey = "synthetic-value"');
    await run(work, ["deploy", "--preview"], { error: "SECRET" });
    writeFileSync(path("web/leak.js"), 'const config={"access_token":"synthetic-value"}');
    await run(work, ["deploy", "--preview"], { error: "SECRET" });
    writeFileSync(path("web/leak.js"), token);
    await run(work, ["deploy", "--preview"], { error: "SECRET" });
    unlinkSync(path("web/leak.js"));
    writeFileSync(path("src/binary"), Buffer.from([0, 255]));
    await run(work, ["deploy", "--preview"], { error: "BINARY_SOURCE" });
    assert.equal(requests.length, count);
    const app = apps.get("sample")!;
    checkoutOverride = { ...app, source: { ...app.source, "unexpected.txt": Buffer.from(token).toString("base64") } };
    await run(root, ["checkout", origin + "/apps/sample"], { error: "SECRET" });
    checkoutOverride = { ...app, source: { ...app.source, "src/image.png": Buffer.from([0, 255]).toString("base64") } };
    await run(root, ["checkout", origin + "/apps/sample"], { error: "BINARY_SOURCE" });
    assert.ok(!existsSync(join(root, "sample")));
    for (const name of ["../escape", ".milk/link.json", ".git/config", "web/.env"]) {
      checkoutOverride = { ...app, source: { ...app.source, [name]: "" } };
      await run(root, ["checkout", origin + "/apps/sample"], { error: name.startsWith("..") ? "BAD_RESPONSE" : "UNSAFE_PATH" });
      assert.ok(!existsSync(join(root, "sample")));
    }
  });

  await t.test("token revocation invalidates saved credentials", async () => {
    const response = await fetch(origin + "/api/tokens/" + id, {
      method: "DELETE", headers: { ...headers, cookie },
    });
    assert.equal(response.status, 200);
    await run(root, ["checkout", origin + "/apps/sample"], { error: "UNAUTHORIZED" });
  });
});
