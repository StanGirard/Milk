// After npm run build. Exercise the actual downloaded package without a
// Docker daemon. Start its two Node entrypoints with private native PG.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { parse } from "yaml";

const random = () => randomBytes(32).toString("hex");
async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return String(port);
}

test("clean CLI install, local session, data, fixtures, sandbox and refresh", async t => {
  const root = mkdtempSync(join(tmpdir(), "milk-installed-"));
  const bin = spawnSync("pg_config", ["--bindir"], { encoding: "utf8" }).stdout?.trim();
  const env = { PATH: [process.env.PATH, bin].filter(Boolean).join(":"), HOME: root };
  const app = join(root, "notes");
  let db = false, child, exited;
  const pg = { ...env, PGHOST: root, PGPORT: await freePort(), PGUSER: "postgres", PGDATABASE: "postgres",
    MILK_DB_PASSWORD: random() };
  function run(cmd, args, options = {}, status = 0) {
    const result = spawnSync(cmd, args, { cwd: root, env, timeout: 90000, ...options });
    assert.equal(result.status, status, cmd + " " + args[0]);
    return result.stdout;
  }
  async function stop() {
    if (!child) return;
    child.kill("SIGTERM");
    const [code] = await exited;
    child = undefined;
    assert.equal(code, 0);
  }
  t.after(async () => {
    try { await stop(); } finally {
      if (db) run("pg_ctl", ["-D", "db", "-m", "fast", "-w", "stop"], { env: pg });
      rmSync(root, { force: true, recursive: true });
    }
  });

  run("npm", ["install", "--offline", "-g", "--prefix", root, resolve("dist/milk-cli.tgz")]);
  const milk = join(root, "bin/milk");
  run(milk, ["init", "notes"]);
  const write = (file, value) => writeFileSync(join(app, file),
    typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value));
  mkdirSync(join(app, "milk"));
  const schema = { tables: { notes: { visibility: "personal", columns: { body: "text" } },
    history: { visibility: "report", columns: { total: "number" } } } };
  write("milk.yaml", { app: "notes", frontend: "web",
    services: { database: { schema: "milk/schema.yaml", seed: "milk/seed.json" }, email: true, storage: { visibility: "personal" },
      jobs: { daily: { cron: "0 9 * * *", action: { type: "script", code: "return { total: 6 * 7 };", table: "history" } } },
      imports: { total: { source: "example", operation: "orders", contract: "a7afa641-4461-4213-a0e3-c54092e36cc4",
        type: "metric", interactive: true, scheduled: false } } },
    connections: { crispy: { connector: "crispy@1", identity: "viewer", allow: ["crispy_find_tenders"] } } });
  write("milk/schema.yaml", schema);
  write("milk/seed.json", { notes: [{ body: "initial" }] });
  write("milk/fixtures.json", { $apps: { total: { value: 17 } }, crispy: { crispy_find_tenders: { count: 0, tenders: [] } } });
  write("web/index.html", `<!doctype html><main></main><script src="/sdk.js"></script>
    <script>milk.auth.getUser().then(u => document.querySelector("main").textContent = u.name)</script>`);
  const media = {
    "pixel.png": Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aXkAAAAASUVORK5CYII=", "base64"),
    "font.woff2": Buffer.from("774f46320001000000ff", "hex"),
  };
  for (const [path, bytes] of Object.entries(media)) write("web/" + path, bytes);
  const remote = { ...env, DOCKER_HOST: "ssh://example.invalid", MILK_ORIGIN: "https://example.invalid" };
  const blocked = command => JSON.parse(run(milk, [command, "--json"], { cwd: app, env: remote }, 1)).error.code;
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  try {
    const denied = run(milk, ["dev", "--port", String(listener.address().port), "--json"],
      { cwd: app, env: remote }, 1);
    assert.equal(JSON.parse(denied).error.code, "PORT_IN_USE");
    assert.ok(listener.listening);
  } finally {
    listener.close();
  }
  assert.equal(blocked("dev"), "LOCAL_ONLY");
  assert.ok(statSync(join(app, "milk/client.ts")).size);
  const home = join(root, ".milk-dev");
  const state = join(home, readdirSync(home)[0]);
  const password = join(state, "password.txt");
  const before = statSync(password);
  assert.equal(statSync(state).mode & 0o777, 0o700);
  assert.equal(before.mode & 0o777, 0o600);
  assert.equal(statSync(join(state, "compose.env")).mode & 0o777, 0o600);
  assert.equal(blocked("stop"), "LOCAL_ONLY");
  assert.equal(blocked("dev"), "LOCAL_ONLY");
  assert.equal(statSync(password).ino, before.ino);
  // Classify Docker's own messages without needing a daemon.
  const fake = join(root, "fake");
  mkdirSync(fake);
  for (const [output, expected] of [
    ["Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?", "DOCKER_NOT_RUNNING"],
    ["unknown shorthand flag: 'p' in -p", "COMPOSE_REQUIRED"],
    ["permission denied while trying to connect to the Docker daemon socket", "DOCKER_PERMISSION"],
    ["failed to resolve source metadata for docker.io/library/node: dial tcp: no such host", "DOCKER_DOWNLOAD_FAILED"],
    ["container milk is unhealthy", "COMPOSE_FAILED"],
  ]) {
    writeFileSync(join(fake, "docker"), `#!/bin/sh
[ "$1" = context ] && echo unix:///var/run/docker.sock && exit
echo "${output}" >&2
exit 1
`, { mode: 0o755 });
    const { error } = JSON.parse(run(milk, ["dev", "--json"], { cwd: app, env: { ...env, PATH: fake + ":" + env.PATH } }, 1));
    assert.equal(error.code, expected);
    const log = join(state, "compose.log");
    assert.ok(error.message.includes(log) && !error.message.includes(output));
    assert.ok(readFileSync(log, "utf8").includes(output));
    assert.equal(statSync(log).mode & 0o777, 0o600);
  }
  const cwd = join(state, readdirSync(state).find(name => /^[0-9a-f]{64}$/.test(name)));
  const { services } = parse(readFileSync(join(cwd, "compose.yaml"), "utf8"));
  assert.equal(services.postgres.image, "postgres:18.7-bookworm");
  assert.equal(services.postgres.volumes[0], "pgdata18:/var/lib/postgresql");
  assert.equal(services.postgres.ports, undefined);
  assert.deepEqual(services.milk.ports, ["127.0.0.1:${DEV_PORT}:${DEV_PORT}"]);
  assert.deepEqual(readdirSync(join(cwd, "dist")).sort(), ["local.mjs", "milk-vite.tgz", "registry", "script-worker.mjs", "sdk.js", "share-font.woff2", "starters", "sync.mjs", "web"]);
  const starters = join(cwd, "dist/starters");
  assert.deepEqual(readdirSync(starters).sort(), [
    "comptoir.json", "conges.json", "dejeuner.json", "dossiers.json", "pistes.json", "point-du-matin.json", "signal.json", "stock.json", "tresorerie.json",
  ]);
  for (const template of readdirSync(starters)) {
    const source = JSON.parse(readFileSync(join(starters, template), "utf8"));
    assert.equal(parse(Buffer.from(source["milk.yaml"], "base64").toString("utf8")).app, template.slice(0, -5));
    assert.ok(source["web/index.html"] && (source["milk/schema.yaml"] || source["milk/schema.ts"]) && source["DESIGN.md"]);
  }
  const image = readFileSync(join(cwd, "Dockerfile"), "utf8");
  for (const source of ["package.json package-lock.json", "apps/server/migrations", "dist"]) {
    assert.ok(image.includes("COPY --chown=1000:1000 " + source + " "));
  }
  assert.ok(image.includes("USER 1000:1000"));
  assert.equal(statSync(join(cwd, "init-db.sql")).mode & 0o777, 0o644);
  run("npm", ["install", "--offline", "-g", "--prefix", join(root, "second"), cwd + ".tgz"]);
  run(join(root, "second/bin/milk"), ["--version"]);
  run("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], { cwd });
  run("initdb", ["-D", "db", "-U", "postgres", "-A", "trust", "--auth-host=scram-sha-256",
    "--no-locale", "-E", "UTF8"], { env: pg });
  run("pg_ctl", ["-D", "db", "-l", "pg.log", "-o", `-h 127.0.0.1 -k .. -p ${pg.PGPORT}`, "-w", "start"], { env: pg });
  db = true;
  run("createdb", ["milk"], { env: pg });
  run("psql", ["-Xq", "-v", "ON_ERROR_STOP=1", "-d", "milk", "-f", join(cwd, "init-db.sql")], { env: pg });
  const port = await freePort();
  const origin = "http://localhost:" + port;
  const settings = { ...env, DEV_PORT: port, DEV_PASSWORD: random(), NODE_ENV: "production",
    PUBLIC_ORIGIN: origin, PORT: port, MILK_SECRET: random(), MILK_BOOTSTRAP_TOKEN: random(),
    DATABASE_URL: `postgresql://milk:${pg.MILK_DB_PASSWORD}@127.0.0.1:${pg.PGPORT}/milk` };
  async function start() {
    child = spawn(process.execPath, ["dist/local.mjs"], { cwd, env: settings });
    exited = once(child, "close");
    assert.ok(await Promise.race([
      once(child.stdout, "data", { signal: AbortSignal.timeout(45000) })
        .then(([chunk]) => chunk.toString().trim() === "Milk ready"),
      exited.then(() => false),
    ]), "start local service");
  }
  function refresh(status = 0) {
    run(milk, ["deploy", "--dry-run", "--artifact"], { cwd: app });
    const file = join(app, ".milk/artifact.json");
    const input = readFileSync(file);
    unlinkSync(file);
    const result = spawnSync(process.execPath, ["dist/sync.mjs"], { cwd, env: settings, input, encoding: "utf8", timeout: 90000 });
    assert.equal(result.status, status);
    assert.equal(result.stdout, "");
    return result.stderr;
  }
  await start();
  refresh();
  for (let i = 0; i < 11; i++) refresh();
  for (const item of ["/r/brief.json", "/registry/", "/registry/gallery.css", "/registry/src/brief.js"]) {
    assert.equal((await fetch(origin + item)).status, 200, item);
  }
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  try {
    await page.goto(origin + "/apps/notes");
    await page.locator('[name="email"]').fill("dev@example.test");
    await page.locator('[name="password"]').fill(settings.DEV_PASSWORD);
    await page.locator("form button.primary").click();

    await page.getByText("Démo locale · Données fictives").waitFor();
    await page.frameLocator("iframe").getByText("Démo locale", { exact: true }).waitFor();
    await page.setViewportSize({ width: 360, height: 740 });
    const bounds = await page.locator("iframe").boundingBox();
    assert.ok(bounds.y >= 24 && bounds.y + bounds.height <= 740);
    await page.goto(origin + "/studio/notes");
    await page.getByRole("heading", { name: "notes", exact: true }).first().waitFor();
    await page.getByLabel("Section du Studio").selectOption("Services");
    await page.getByText("Simulé", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /Resend/ }).count(), 0);
  } catch {
    throw Error("Local browser login, sandbox or Studio failed at " + new URL(page.url()).pathname);
  }
  const path = "/api/apps/notes";
  const mixed = await fetch(origin + "/api/me", {
    headers: { authorization: "Bearer invalid", cookie: "other=unrelated" },
  });
  assert.equal(mixed.status, 403);
  assert.equal((await fetch(origin + path)).status, 401);
  async function call(suffix = "", body) {
    const response = await page.request.fetch(origin + path + suffix, {
      method: body ? "POST" : "GET", headers: { origin }, data: body,
    });
    assert.equal(response.status(), 200, suffix);
    return response.json();
  }
  const { revisionId } = await call();
  const tests = "/job-tests/" + revisionId;
  const [{ stamp }] = (await call(tests)).tests;
  const tested = await call(tests + "/daily", { version: 1, stamp, confirm: true });
  assert.deepEqual(tested.sample, [{ name: "total", value: 42 }]);
  assert.equal((await call("/data/history")).rows.length, 0);
  assert.equal((await call("/jobs/daily/run", { version: 1 })).rows, 1);
  assert.equal((await call("/data/history")).rows[0].total, 42);
  const runtime = (op, args) => call("/runtime", { revisionId, request: { id: "1", op, args } });
  const local = { environment: "development", email: "simulated", storage: "personal" };
  assert.deepEqual((await runtime("services.status", {})).data, local);
  assert.deepEqual((await runtime("apps.call", { name: "total", input: {} })).data, { value: 17, simulated: true });
  assert.match(readFileSync(join(app, "milk/client.ts"), "utf8"), /call\(name: "total"/);
  const receipt = await runtime("email.send", { to: "team@example.org", subject: "Rapport", text: "Exemple" });
  assert.equal(receipt.data.simulated, true);
  assert.equal((await call("/services")).email.sent, 0);
  const photo = { type: "image/png", name: "pixel.png", base64: media["pixel.png"].toString("base64") };
  const upload = (await runtime("storage.upload", photo)).data;
  assert.equal(upload.name, photo.name);
  assert.equal((await runtime("storage.get", { id: upload.id })).data.base64, photo.base64);
  const toggle = enabled => page.request.patch(origin + path + "/services",
    { headers: { origin }, data: { service: "storage", enabled } });
  assert.equal((await toggle(false)).status(), 200);
  refresh();
  assert.equal((await runtime("services.status", {})).data.storage, "off");
  assert.equal((await toggle(true)).status(), 200);
  // The dev server refuses real provider configuration even if the request
  // is made directly, without the local Studio controls.
  const key = "re_" + random();
  const off = await page.request.post(origin + path + "/email/domains", { headers: { origin }, data: { key } });
  assert.equal(off.status(), 403);
  assert.equal((await off.json()).error.code, "LOCAL_ONLY");
  const storageAttempt = await page.request.put(origin + path + "/storage", { headers: { origin },
    data: { provider: "s3", endpoint: "https://objects.example", bucket: "photos",
      region: "auto", accessKeyId: random(), secretAccessKey: random() } });
  assert.equal(storageAttempt.status(), 403);
  assert.equal((await storageAttempt.json()).error.code, "LOCAL_ONLY");
  assert.deepEqual((await call("/data/notes")).rows.map(r => r.body), ["initial"]);
  assert.ok((await runtime("db.query", { action: "insert", table: "notes", values: { body: "saved" } })).ok);
  const fixture = { alias: "crispy", tool: "crispy_find_tenders", input: { deadline_within_days: 7 } };
  assert.deepEqual((await runtime("connections.call", fixture)).data, { count: 0, tenders: [] });
  assert.equal((await runtime("connections.call", { ...fixture, input: {} })).error.code, "INVALID_REQUEST");
  const { url } = await call("/frame", { revisionId });
  for (const [file, bytes] of Object.entries(media)) {
    assert.deepEqual(Buffer.from(await (await fetch(new URL(file, url))).arrayBuffer()), bytes);
    assert.equal((await call("/checkout")).source["web/" + file], bytes.toString("base64"));
  }
  await stop();
  await start();
  write("web/index.html", "<h1>Modifié</h1>");
  refresh();
  assert.equal((await call()).version, 2);
  const { url: edited } = await call("/frame", { revisionId: (await call()).revisionId });
  assert.equal(await (await fetch(edited)).text(), "<h1>Modifié</h1>");
  assert.deepEqual((await call("/data/notes")).rows.map(r => r.body).sort(), ["initial", "saved"]);
  assert.equal((await fetch(url)).status, 409);
  schema.tables.notes.columns.body = "number";
  write("milk/schema.yaml", schema);
  const mismatch = JSON.parse(run(milk, ["deploy", "--dry-run", "--json"], { cwd: app }, 1)).error;
  assert.match(mismatch.code + " " + mismatch.message, /INVALID_SEED .*notes\[0\]\.body is a string/);
  write("milk/seed.json", { notes: [{ body: 1 }] });
  const refused = JSON.parse(refresh(1));
  assert.equal(refused.code, "INCOMPATIBLE_SCHEMA");
  assert.match(refused.message, /notes\.body changed from text to number.*milk dev --reset/);
  assert.equal((await call()).version, 2);
  schema.tables.notes.columns.body = "text";
  write("milk/seed.json", { notes: [{ body: "initial" }] });
  schema.tables.notes.columns.extra = "number";
  write("milk/schema.yaml", schema);
  unlinkSync(join(app, "milk/fixtures.json"));
  refresh();
  const next = await call();
  assert.equal(next.version, 3);
  assert.deepEqual((await call("/runtime", { revisionId: next.revisionId,
    request: { id: "3", op: "storage.list", args: {} } })).data, [upload]);
  const missing = await call("/runtime", { revisionId: next.revisionId,
    request: { id: "2", op: "connections.call", args: fixture } });
  assert.equal(missing.error.code, "DISCONNECTED");
  const noExample = await call("/runtime", { revisionId: next.revisionId,
    request: { id: "4", op: "apps.call", args: { name: "total", input: {} } } });
  assert.equal(noExample.error.code, "APP_FIXTURE_MISSING");
  assert.deepEqual((await call("/data/notes")).rows.map(r => r.extra), [null, null]);
});
