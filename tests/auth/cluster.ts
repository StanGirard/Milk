import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { Pool } from "pg";

export function cluster(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "milk-pg-"));
  const data = join(root, "data");
  const env = { PATH: process.env.PATH };
  try {
    const bin = execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
    env.PATH = `${env.PATH}:${bin}`;
  } catch {
    // PostgreSQL binaries may already be on PATH without pg_config.
  }
  const run = (command: string, ...args: string[]) =>
    execFileSync(command, ["-D", data, ...args], { env, cwd: root });
  let started = false;
  t.after(async () => {
    try {
      // A backend still closing may report the shutdown below.
      pool.on("error", () => {});
      await pool.end();
    } finally {
      if (started) run("pg_ctl", "-w", "-m", "fast", "stop");
      rmSync(root, { recursive: true, force: true });
    }
  });
  // Only the private socket accepts connections. Never inherit a deployment URL.
  const pool = new Pool({ host: root, database: "postgres", user: "milk_test", port: 5432 });
  run("initdb", "-A", "trust", "--auth-host=reject", "-U", "milk_test", "--no-locale", "-E", "UTF8");
  run("pg_ctl", "-w", "-l", join(root, "postgres.log"), "-o", "-h '' -k .. -p 5432", "start");
  started = true;
  return pool;
}
