import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { betterAuth } from "better-auth";
import { Pool } from "pg";
import { MetadataStore, migrate } from "./index.js";

function cluster(t: TestContext) {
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

test("real PostgreSQL metadata and identities", async (t) => {
  const pool = cluster(t);
  const store = new MetadataStore(pool);
  await Promise.all(Array.from({ length: 5 }, () => migrate(pool)));
  assert.equal(await store.getRevision("notes", "one"), null);

  const auth = betterAuth({
    database: pool,
    baseURL: "http://localhost:3000",
    secret: randomBytes(32).toString("hex"),
    emailAndPassword: { enabled: true },
  });
  const credentials = { email: "owner@example.org", password: randomBytes(20).toString("hex") };
  const { user } = await auth.api.signUpEmail({ body: { ...credentials, name: "Owner" } });
  const session = await auth.api.signInEmail({ body: credentials });
  assert.equal(session.user.id, user.id);
  await pool.query("insert into milk.workspace_members(user_id,is_admin) values ($1,true)", [user.id]);

  const source = { "milk.yaml": Buffer.from("app: notes\nfrontend: web").toString("base64") };
  const assets = { "index.html": Buffer.from("Été").toString("base64") };
  await store.transaction(async (client) => {
    await client.query(`insert into milk.apps(id,slug,name,owner_id,revision_id)
      values ('app','notes','Notes',$1,'one')`, [user.id]);
    for (const id of ["one", "two", "three"]) {
      await client.query(`insert into milk.revisions
        (id,app_id,author_id,base_version,manifest,source,assets)
        values ($1,'app',$2,$3,$4,$5,$6)`,
      [id, user.id, id === "one" ? 0 : 1, { app: "notes", frontend: "web" }, source, assets]);
    }
    await client.query("insert into milk.activations values ('app',1,'one',$1)", [user.id]);
  });

  await t.test("repeat migration preserves exact source and assets with slug isolation", async () => {
    await migrate(pool);
    const result = await store.getRevision("notes", "one");
    assert.deepEqual(result?.source, source);
    assert.deepEqual(result?.assets, assets);
    assert.equal(await store.getRevision("other", "one"), null);
  });

  await t.test("rolled-back writes and deferred activation violations never persist", async () => {
    await assert.rejects(store.transaction(async (client) => {
      await client.query("insert into milk.favorites values ('app',$1)", [user.id]);
      throw new Error("provisioning failed");
    }), /provisioning failed/);
    assert.equal((await pool.query("select * from milk.favorites")).rowCount, 0);
    await assert.rejects(store.transaction(async (client) => {
      await client.query("update milk.apps set version=2 where id='app'");
    }), { code: "23503" });
    assert.equal((await pool.query("select version from milk.apps")).rows[0].version, 1);
  });

  await t.test("a repeat migration never waits on or deadlocks with a serving release", async () => {
    // Publishing locks the membership first and appends to the audit last.
    await store.transaction(async client => {
      await client.query("select from milk.workspace_members for share");
      const candidate = migrate(pool);
      assert.equal(await Promise.race([candidate.then(() => "migrated"), delay(3000, "blocked")]), "migrated");
      await client.query("insert into milk.audit(action) values ('published')");
    });
    // An unknown or older marker still applies every idempotent statement.
    await pool.query("comment on schema milk is 'older'; drop index milk.audit_by_app");
    await migrate(pool);
    assert.equal((await pool.query("select to_regclass('milk.audit_by_app') as index")).rows[0].index, "milk.audit_by_app");
  });

  await t.test("a connection lost inside a transaction rejects it without ending the process", async () => {
    await assert.rejects(store.transaction(async client => {
      const { rows: [{ pid }] } = await client.query("select pg_backend_pid() as pid");
      await pool.query("select pg_terminate_backend($1, 2000)", [pid]);
      await delay(100);
      await client.query("select 1");
    }));
    assert.equal(await store.transaction(async client => (await client.query("select 1")).rowCount), 1);
  });

  await t.test("two previews coexist but production is unique", async () => {
    const add = (kind: string, id: string) => pool.query(
      "insert into milk.environments values ('app',$1,$2,$3,$4,'{}')",
      [kind, id, `schema_${kind}_${id}`, `role_${kind}_${id}`]);
    await add("production", "one");
    await add("preview", "two");
    await add("preview", "three");
    await assert.rejects(add("production", "two"), { code: "23505", constraint: "one_production" });
  });

  await t.test("history and approved connectors are append-only", async () => {
    await pool.query(`insert into milk.connectors values
      ('demo@1','Demo','https://example.org','[]',$1)`, [user.id]);
    for (const statement of [
      "update milk.revisions set assets='{}'", "delete from milk.activations",
      "update milk.connectors set tools='[]'", "truncate milk.audit",
    ]) await assert.rejects(pool.query(statement), { code: "55000" });
  });

  await t.test("MERGE cannot update or delete append-only rows", async () => {
    await pool.query("insert into milk.audit(action) values ('created')");
    for (const table of ["revisions", "activations", "connectors", "audit"]) {
      const guards = await pool.query(`
        select event_manipulation, action_orientation from information_schema.triggers
        where event_object_schema = 'milk' and event_object_table = $1 and action_timing = 'BEFORE'
        order by event_manipulation, action_orientation`, [table]);
      assert.deepEqual(guards.rows, ["DELETE", "UPDATE"].flatMap(event_manipulation =>
        ["ROW", "STATEMENT"].map(action_orientation => ({ event_manipulation, action_orientation }))));
      const before = await pool.query(`select * from milk.${table} order by created_at, 1`);
      assert.ok(before.rowCount);
      for (const action of ["update set created_at = now()", "delete"]) {
        await assert.rejects(pool.query(`
          merge into milk.${table} using (values (1)) as source(n) on true
          when matched then ${action}`), { code: "55000" });
      }
      await assert.rejects(pool.query(`delete from milk.${table} where false`), { code: "55000" });
      assert.deepEqual((await pool.query(`select * from milk.${table} order by created_at, 1`)).rows, before.rows);
    }
  });

  await t.test("an unprivileged data role cannot read identity or app metadata", async () => {
    await pool.query("create role app_reader nologin");
    for (const table of ['public."user"', 'public."session"', 'public."account"', 'public."verification"',
      "milk.revisions", "milk.cli_tokens", "milk.user_connections"]) {
      await assert.rejects(store.transaction(async (client) => {
        await client.query("set local role app_reader");
        await client.query(`select * from ${table}`);
      }), { code: "42501" });
    }
  });
});
