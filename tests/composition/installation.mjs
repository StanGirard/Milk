import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const random = () => randomBytes(32).toString("hex");

async function freePort() {
  const socket = createServer().listen(0);
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  await once(socket, "close");
  return String(port);
}

// No supplied origin, database, bootstrap, connector or CLI configuration.
// MILK_IMAGE runs the server from that local image on the host network, with
// dist/ copied out of it. The database, CLI and browser stay native.
export async function installation(t, { signup = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "milk-server-"));
  let running = false;
  let server;
  let exited;
  let unexpectedLog = false;
  t.after(async () => {
    try { await stop(); } finally {
      stopDatabase();
      rmSync(root, { force: true, recursive: true });
    }
  });
  const bin = spawnSync("pg_config", ["--bindir"], { encoding: "utf8" }).stdout?.trim();
  const env = { PATH: [bin, process.env.PATH].filter(Boolean).join(":"), HOME: root };
  const pg = { ...env, PGHOST: root, PGUSER: "postgres", PGDATABASE: "postgres",
    MILK_DB_PASSWORD: random() };
  function run(file, ...args) {
    const result = spawnSync(file, args, { env: pg, stdio: "ignore" });
    assert.equal(result.status, 0, file);
  }
  const cluster = join(root, "db");
  run("initdb", "-D", cluster, "-U", "postgres", "-A", "trust", "--auth-host=scram-sha-256",
    "--no-locale", "-E", "UTF8");
  pg.PGPORT = await freePort();
  run("pg_ctl", "-D", cluster, "-l", join(root, "postgres.log"), "-o",
    `-h 127.0.0.1 -k .. -p ${pg.PGPORT}`, "-w", "start");
  running = true;
  function stopDatabase() {
    if (running) run("pg_ctl", "-D", cluster, "-m", "fast", "-w", "stop");
    running = false;
  }
  run("createdb", "milk");
  run("psql", "-Xq", "-v", "ON_ERROR_STOP=1", "-d", "milk", "-f", "ops/init-db.sql");

  const port = await freePort();
  const origin = "http://localhost:" + port;
  const bootstrap = random();
  const settings = {
    ...env, PORT: port, PUBLIC_ORIGIN: origin, NODE_ENV: "production",
    DATABASE_URL: `postgresql://milk:${pg.MILK_DB_PASSWORD}@127.0.0.1:${pg.PGPORT}/milk`,
    MILK_SECRET: random(), MILK_BOOTSTRAP_TOKEN: bootstrap, MILK_SIGNUP_ENABLED: String(signup),
  };
  const image = process.env.MILK_IMAGE;
  const container = "milk-smoke-" + port;
  function launch() {
    if (!image) return spawn(process.execPath, ["dist/server.mjs"], { env: settings, stdio: ["ignore", "pipe", "pipe"] });
    // The client forwards SIGTERM and returns the exit code of PID 1.
    const { PATH, HOME, ...values } = settings;
    return spawn("docker", ["run", "--rm", "--pull=never", "--network=host", "--name", container,
      ...Object.keys(values).flatMap(key => ["-e", key]), image],
    { env: { ...process.env, ...values }, stdio: ["ignore", "pipe", "pipe"] });
  }
  function kill() {
    if (image) spawnSync("docker", ["kill", container], { stdio: "ignore" });
    server.kill("SIGKILL");
  }
  async function stop() {
    if (!server) return;
    server.kill("SIGTERM");
    const timeout = setTimeout(kill, 15000);
    const [code] = await exited;
    clearTimeout(timeout);
    server = undefined;
    assert.equal(code, 0, "graceful server exit");
    assert.ok(!unexpectedLog, "unexpected server log output");
  }
  async function start() {
    server = launch();
    exited = once(server, "close");
    let stage = "";
    server.stderr.on("data", chunk => {
      const text = chunk.toString();
      const failure = /^Milk server failed during (configuration|migration|database service|routes|HTTP listener|job runner|shutdown)\.\n$/.exec(text);
      if (failure) stage = " during " + failure[1];
      if (!/^(Database connection lost\n)+$/.test(text)) unexpectedLog = true;
    });
    // Only make requests once our own child confirms the bind succeeded.
    const ready = await Promise.race([
      once(server.stdout, "data", { signal: AbortSignal.timeout(45000) })
        .then(([chunk]) => chunk.toString().trim() === "Milk ready"),
      exited.then(() => false),
    ]);
    if (!ready) {
      // Do not fail a second time in stop() and skip the remaining browser
      // teardown hooks when the child already exited before reporting ready.
      if (server.exitCode !== null || server.signalCode !== null) server = undefined;
      assert.fail("built server startup" + stage);
    }
    server.stdout.on("data", () => { unexpectedLog = true; });
  }
  await start();
  function cli(cwd, token, ...args) {
    const result = spawnSync(process.execPath, [resolve("dist/cli.mjs"), ...args, "--json"], {
      cwd, env: { ...env, MILK_ORIGIN: origin, MILK_TOKEN: token }, encoding: "utf8", timeout: 30000,
    });
    assert.equal(result.status, 0, "milk " + args[0]);
    return JSON.parse(result.stdout);
  }
  return { root, origin, bootstrap, cli, stopDatabase, async restart({ crispy } = {}) {
    await stop();
    delete settings.MILK_BOOTSTRAP_TOKEN;
    if (crispy) settings.MILK_CRISPY_URL = crispy === "moved"
      ? "https://synthetic.example/moved" : "https://synthetic.example/mcp";
    else delete settings.MILK_CRISPY_URL;
    await start();
  } };
}
