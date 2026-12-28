import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { Pool } from "pg";
import { migrate } from "../../apps/server/src/base/index.js";
import { startData, type DataService } from "../../apps/server/src/data/index.js";

async function freePort() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  socket.close();
  await once(socket, "close");
  if (!address || typeof address === "string") throw new Error("No local port");
  return address.port;
}

export async function cluster(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "milk-data-"));
  const backup = join(root, "backup");
  let path = process.env.PATH;
  try {
    path += ":" + execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
  } catch {
    // All tools may already be on PATH.
  }
  const env: NodeJS.ProcessEnv = {
    PATH: path, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
    PGHOST: root, PGUSER: "postgres", PGDATABASE: "postgres",
  };
  const run = (file: string, ...args: string[]) => execFileSync(file, args, { env });
  let running = false;
  let service: DataService | undefined;
  let pool: Pool | undefined;
  let data = "";
  async function stop() {
    await service?.close();
    // A backend still closing may report the shutdown below.
    pool?.on("error", () => {});
    await pool?.end();
    if (running) run("pg_ctl", "-D", data, "-m", "fast", "-w", "stop");
    running = false;
  }
  t.after(async () => {
    await stop();
    rmSync(root, { force: true, recursive: true });
  });
  async function boot(database: string) {
    data = join(root, database);
    run("initdb", "-D", data, "-U", "postgres", "-A", "trust", "--auth-host=scram-sha-256",
      "--no-locale", "-E", "UTF8");
    // initdb can take several seconds when suites start in parallel. Select
    // the port immediately before binding it, including on restore.
    const port = await freePort();
    env.PGPORT = String(port);
    run("pg_ctl", "-D", data, "-l", join(root, database + ".log"), "-o",
      `-h 127.0.0.1 -k .. -p ${port}`, "-w", "start");
    running = true;
    run("createdb", "milk");
    execFileSync("psql", ["-Xq", "-v", "ON_ERROR_STOP=1", "-d", "milk", "-f", "ops/init-db.sql"], {
      env: { ...env, MILK_DB_PASSWORD: randomBytes(32).toString("hex") },
    });
    if (database !== "milk") run("ops/restore", backup, database);
    const config = { host: root, port, database, user: "milk" };
    const owner = pool = new Pool(config);
    await migrate(owner);
    const databaseUrl = `postgresql://milk@127.0.0.1:${port}/${database}`;
    async function restart(secret?: string) {
      await service?.close();
      service = await startData({ pool: owner, databaseUrl, secret });
      return service;
    }
    return {
      owner, config, databaseUrl, restart, api: await restart(),
      async restore() {
        await service?.close();
        run("ops/backup", database, backup);
        await stop();
        return boot("restored");
      },
    };
  }
  return boot("milk");
}
