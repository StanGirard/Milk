import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { betterAuth } from "better-auth";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { Pool } from "pg";
import { MetadataStore, migrate } from "../../apps/server/src/base/index.js";
import { registerRuntime, type RuntimeDeps } from "../../apps/server/src/runtime/index.js";

function cluster(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "milk-runtime-"));
  const env = { PATH: process.env.PATH };
  try {
    env.PATH += ":" + execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
  } catch {
    // Use binaries on PATH.
  }
  const run = (command: string, ...args: string[]) =>
    execFileSync(command, ["-D", "data", ...args], { env, cwd: root });
  const pool = new Pool({ host: root, database: "postgres", user: "runtime_test", port: 5432 });
  let started = false;
  t.after(async () => {
    try {
      // A backend still closing may report the shutdown below.
      pool.on("error", () => {});
      await pool.end();
    } finally {
      if (started) run("pg_ctl", "-m", "fast", "-w", "stop");
      rmSync(root, { recursive: true, force: true });
    }
  });
  run("initdb", "-A", "trust", "--auth-host=reject", "-U", "runtime_test", "--no-locale", "-E", "UTF8");
  run("pg_ctl", "-w", "-l", "pg.log", "-o", "-h '' -k .. -p 5432", "start");
  started = true;
  return pool;
}

export function encoded(files: Record<string, string | Uint8Array>) {
  return Object.fromEntries(Object.entries(files).map(([key, value]) =>
    [key, Buffer.from(value).toString("base64")]));
}

export async function fixture(t: TestContext, origin: string, assets: Record<string, string>) {
  const pool = cluster(t);
  await migrate(pool);
  const secret = randomBytes(32).toString("hex");
  const auth = betterAuth({
    database: pool, baseURL: origin, secret, emailAndPassword: { enabled: true },
  });
  async function joinMember(name: string) {
    const { headers, response } = await auth.api.signUpEmail({
      body: { name, email: name + "@example.org", password: randomBytes(24).toString("hex") },
      returnHeaders: true,
    });
    const { id, email } = response.user;
    await pool.query("insert into milk.workspace_members(user_id,is_admin) values ($1,$2)", [id, name === "admin"]);
    const cookie = headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    return { actor: { id, name, email }, cookie };
  }
  const owner = await joinMember("owner");
  const store = new MetadataStore(pool);
  await store.transaction(async db => {
    await db.query(`insert into milk.apps(id,slug,name,owner_id,revision_id)
      values ('a','notes','Notes',$1,'live'),('b','other','Other',$1,'separate')`, [owner.actor.id]);
    const manifest = {
      app: "notes", frontend: "web", services: { database: { schema: "milk/schema.yaml" } },
      connections: { demo: { connector: "demo@1", identity: "viewer", allow: ["list"] } },
    };
    for (const id of ["live", "preview", "separate"]) {
      const other = id === "separate";
      await db.query(`insert into milk.revisions
          (id,app_id,author_id,base_version,manifest,source,assets) values ($1,$2,$3,$4,$5,$6,$7)`,
      [id, other ? "b" : "a", owner.actor.id, id === "preview" ? 1 : 0,
        other ? { app: "other", frontend: "web" } : manifest,
        encoded({ "private.js": "editable source" }),
        id === "live" ? assets : encoded({ "index.html": id, [id + ".js"]: id })]);
    }
    await db.query("insert into milk.activations values ('a',1,'live',$1),('b',1,'separate',$1)", [owner.actor.id]);
  });

  // Record the exact public service inputs. No application data or provider access.
  const queries: Parameters<RuntimeDeps["query"]>[0][] = [];
  const calls: Parameters<RuntimeDeps["connections"]["call"]>[0][] = [];
  const app = new Hono();
  registerRuntime(app, {
    pool, secret, publicOrigin: origin,
    async requireActor(c) {
      const session = await auth.api.getSession({ headers: c.req.raw.headers });
      if (!session) throw new HTTPException(401);
      return session.user;
    },
    async query(input) {
      queries.push(input);
      if (input.query.table === "broken") {
        throw Object.assign(new Error("internal diagnostic"), { status: 409, code: "INVALID_DATA" });
      }
      return [];
    },
    connections: {
      async call(input) {
        calls.push(input);
        if (input.call.input.fail) throw new Error("internal diagnostic");
        return { items: [] };
      },
    },
  });
  return { app, pool, store, owner, joinMember, queries, calls };
}
