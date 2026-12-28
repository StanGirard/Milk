import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Client } from "pg";
import { MetadataStore } from "../../apps/server/src/base/index.js";
import { provisionDatabase, startData } from "../../apps/server/src/data/index.js";
import type { DatabaseSchema, DbQuery } from "../../packages/core/src/index.js";
import { cluster } from "./cluster.js";

const schema: DatabaseSchema = { tables: {
  notes: { visibility: "personal", columns: { body: "text", user: "text" } },
  votes: { visibility: "team", columns: { score: "number", ok: "boolean", payload: "json" } },
} };
const primary = { appId: "a", environment: "production", revisionId: "one", actorId: "alice" } as const;
const select: DbQuery = { table: "notes", action: "select" };

test("private PostgREST with a CREATEROLE database owner", async t => {
  const { owner, api, config, databaseUrl, restart, restore } = await cluster(t);
  const store = new MetadataStore(owner);
  await t.test("metadata only, no apps", async () => {
    assert.equal(await api.ready(), true);
    await assert.rejects(api.query({ ...primary, query: select }), { status: 404 });
    const { rows } = await owner.query(`SELECT rolsuper, rolcreaterole FROM pg_roles WHERE rolname = current_user`);
    assert.deepEqual(rows, [{ rolsuper: false, rolcreaterole: true }]);
  });
  await owner.query(`
    INSERT INTO public."user" (id,name,email) VALUES
      ('alice','Alice','a@example.org'), ('bob','Bob','b@example.org');
    INSERT INTO milk.workspace_members(user_id) VALUES ('alice'), ('bob');
  `);
  const seed = { notes: [{ body: "fixture" }] };
  async function publish(appId: string, revisionId: string, environment: "production" | "preview",
    next: DatabaseSchema | null = schema, order = { pointerFirst: false, activationFirst: false }) {
    return store.transaction(async c => {
      const app = await c.query("SELECT version FROM milk.apps WHERE id=$1 FOR UPDATE", [appId]);
      const version = app.rows[0]?.version ?? 0;
      if (!version) {
        await c.query(`INSERT INTO milk.apps (id,slug,name,owner_id,revision_id)
          VALUES ($1,$1,$1,'alice',$2)`, [appId, revisionId]);
        await c.query("INSERT INTO milk.app_members VALUES ($1,'bob','viewer')", [appId]);
      }
      const services = next ? { database: { schema: "schema.yaml" } } : {};
      const source = { "schema.yaml": Buffer.from(JSON.stringify(next)).toString("base64") };
      await c.query(`INSERT INTO milk.revisions (id,app_id,author_id,base_version,manifest,source,assets)
        VALUES ($1,$2,'alice',$3,$4,$5,'{}') ON CONFLICT DO NOTHING`,
      [revisionId, appId, version, { app: appId, frontend: "web", services }, source]);
      const release = [appId, version + 1, revisionId];
      const movePointer = () => c.query("UPDATE milk.apps SET version=$2, revision_id=$3 WHERE id=$1", release);
      const activate = () => c.query("INSERT INTO milk.activations VALUES ($1,$2,$3,'alice')", release);
      const production = environment === "production";
      if (production && order.pointerFirst) await movePointer();
      if (production && order.activationFirst) await activate();
      if (next) await provisionDatabase(c, {
        appId, environment, revisionId, actorId: "alice", schema: next, seed,
      });
      if (production && !order.activationFirst) await activate();
      if (production && !order.pointerFirst) await movePointer();
    });
  }

  await t.test("publisher rollback includes DDL and membership changes", async () => {
    await assert.rejects(store.transaction(async client => {
      await client.query("INSERT INTO milk.apps (id,slug,name,owner_id,revision_id) VALUES ('a','a','a','alice','one')");
      await client.query(`INSERT INTO milk.revisions (id,app_id,author_id,base_version,manifest,source,assets)
        VALUES ('one','a','alice',0,'{}','{}','{}')`);
      await provisionDatabase(client, { ...primary, schema });
      throw new Error("abort publish");
    }), /abort publish/);
    assert.equal((await owner.query("SELECT FROM milk.environments")).rowCount, 0);
    assert.equal((await owner.query("SELECT FROM pg_roles WHERE rolname LIKE 'milk_role_%'")).rowCount, 0);
    assert.equal((await owner.query("SELECT FROM pg_namespace WHERE nspname LIKE 'milk_data_%'")).rowCount, 0);
  });
  await publish("a", "one", "production");
  await publish("b", "two", "production");
  await publish("c", "three", "production", null);
  const query = (input: DbQuery, actorId = "alice") => api.query({ ...primary, actorId, query: input });
  await t.test("hot provision and personal CRUD", async () => {
    assert.deepEqual(await query(select), []);
    const [row] = await query({ ...select, action: "insert", values: { body: "mine" } });
    assert.equal(row.user_id, "alice");
    assert.ok(row.created_at);
    assert.ok(row.id);
    const filters = [{ column: "id", value: row.id }];
    assert.deepEqual(await query(select, "bob"), []);
    assert.deepEqual(await query({ ...select, action: "update", values: { body: "bad" }, filters }, "bob"), []);
    assert.deepEqual(await query({ ...select, action: "delete", filters }, "bob"), []);
    assert.deepEqual(await query({ ...select, columns: "id, body", filters }), [{ id: row.id, body: "mine" }]);
  });

  await t.test("generated strings, user_id filters and nullable app columns", async () => {
    const filters = [{ column: "user_id", value: "alice" }];
    const [row] = await query({ ...select, filters });
    assert.equal(typeof row.id, "string");
    assert.equal(typeof row.created_at, "string");
    assert.equal(row.user_id, "alice");
    assert.equal(row.body, "mine");
    assert.equal(row.user, null);
    assert.deepEqual(await query({ ...select, filters }, "bob"), []);
    await assert.rejects(query({ ...select, filters: [{ column: "user_id", value: 42 }] }), { status: 400 });
    const [added] = await query({ ...select, action: "insert", values: { user: "Élodie", body: null } });
    assert.equal(added.body, null);
    assert.equal(added.user, "Élodie");
    const byId = [{ column: "id", value: added.id }];
    await assert.rejects(query({ ...select, action: "update", filters: byId, values: { user_id: "bob" } }),
      { status: 400 });
    await query({ ...select, action: "delete", filters: byId });
  });

  await t.test("team CRUD, sparse batches and literal filters", async () => {
    const votes: DbQuery = { table: "votes", action: "select" };
    const payload = { x: ["&or=(score.gt.0)", 42] };
    const rows = await query({ ...votes, action: "insert", values: [{ score: 0, payload }, { ok: false }] });
    assert.equal(rows.length, 2);
    const filters = [{ column: "payload", value: payload }];
    const [edited] = await query({ ...votes, action: "update", filters, values: { score: 3 } }, "bob");
    assert.equal(edited.score, 3);
    assert.equal(edited.user_id, "alice");
    assert.equal((await query({ ...votes, action: "delete", filters }, "bob")).length, 1);
    assert.deepEqual(await query({ ...votes, columns: "ok", filters: [{ column: "score", value: null }] }), [{ ok: false }]);
    const literal = "x&select=*&or=(body.eq.mine)";
    await query({ ...select, action: "insert", values: { body: literal } });
    const deleted = await query({ ...select, action: "delete", filters: [{ column: "body", value: literal }] });
    assert.deepEqual(deleted.map(row => row.body), [literal]);
  });

  await t.test("reject unsafe queries before execution", async () => {
    for (const input of [
      { table: "milk.apps" }, { table: "unknown" }, { table: "constructor" },
      { columns: "id,*,votes(*)" }, { columns: "body::jsonb" },
      { action: "delete" }, { action: "update", values: { body: "mass" }, filters: [] },
      { action: "insert", values: [] }, { action: "insert", values: { body: 1 } },
      { action: "insert", values: { body: "x", extra: "x" } },
      ...["user_id", "id", "created_at"].map(key => ({ action: "insert", values: { [key]: "x" } })),
      ...["order", "limit", "extra", "id.in"].map(column => ({ action: "delete", filters: [{ column, value: "x" }] })),
    ] as Partial<DbQuery>[]) await assert.rejects(query({ ...select, ...input }), { status: 400 });
    assert.equal((await query(select)).length, 1);
  });

  await t.test("encoded filter bounds apply before select, update and delete", async () => {
    const value = "a".repeat(8192 - "/notes?select=id&body=eq.".length);
    const [row] = await query({ ...select, action: "insert", values: { body: value } });
    const exact = { ...select, columns: "id", filters: [{ column: "body", value }] };
    assert.deepEqual(await query(exact), [{ id: row.id }]);
    const tooLarge = { status: 413, code: "QUERY_TOO_LARGE" };
    for (const filter of [
      { column: "body", value: value + "a" },
      { column: "body", value: "é".repeat(1500) },
      { column: "payload", value: { note: "x".repeat(100_000) } },
    ]) {
      const table = filter.column === "payload" ? "votes" : "notes";
      const values: DbQuery["values"] = table === "votes" ? { ok: true } : { body: "changed" };
      const request = { ...exact, table, filters: [filter] };
      await assert.rejects(query(request), tooLarge);
      await assert.rejects(query({ ...request, action: "update", values }), tooLarge);
      await assert.rejects(query({ ...request, action: "delete" }), tooLarge);
    }
    await assert.rejects(query({ ...exact, filters: Array(2).fill({ column: "body", value: "x".repeat(4100) }) }), tooLarge);
    assert.deepEqual(await query({ ...exact, action: "delete" }), [{ id: row.id }]);
  });

  await t.test("app, disabled database, actor and preview isolation", async () => {
    assert.deepEqual(await api.query({ ...primary, appId: "b", revisionId: "two", query: select }), []);
    await assert.rejects(api.query({ ...primary, appId: "c", revisionId: "three", query: select }), { status: 404 });
    await assert.rejects(query(select, "unknown"), { status: 404 });
    await owner.query("UPDATE milk.workspace_members SET disabled=true WHERE user_id='bob'");
    await assert.rejects(query(select, "bob"), { status: 404 });
    await owner.query("UPDATE milk.workspace_members SET disabled=false WHERE user_id='bob'");

    const preview = { ...primary, environment: "preview", revisionId: "p1", query: select } as const;
    for (const key of ["user_id", "order", "id", "xmin", "created_at", "unsafe;sql"]) {
      const bad = structuredClone(schema);
      bad.tables.notes.columns[key] = "text";
      await assert.rejects(publish("a", "p1", "preview", bad), { status: 400 });
    }
    await publish("a", "p1", "preview");
    await publish("a", "p2", "preview");
    await publish("a", "p2", "preview");
    await assert.rejects(api.query({ ...preview, actorId: "bob" }), { status: 404 });
    await assert.rejects(api.query({ ...preview, revisionId: "one" }), { status: 404 });
    await assert.rejects(api.query({ ...preview, appId: "b" }), { status: 404 });
    await Promise.all(["p1", "p2"].map(async revisionId => {
      const rows = await api.query({ ...preview, revisionId });
      assert.deepEqual(rows.map(row => row.body), ["fixture"]);
      assert.equal(rows[0].user_id, "alice");
    }));
    await api.query({ ...preview, query: { ...select, action: "insert", values: { body: "only p1" } } });
    assert.equal((await api.query(preview)).length, 2);
    assert.equal((await api.query({ ...preview, revisionId: "p2" })).length, 1);
    assert.equal((await query(select)).length, 1);
  });

  const other = (input: DbQuery) => api.query({ ...primary, appId: "b", revisionId: "two", query: input });
  await t.test("row limits reject overflow without partial reads or mutations", async () => {
    const rows = Array.from({ length: 1000 }, () => ({ body: "batch" }));
    const tooMany = { status: 413, code: "TOO_MANY_ROWS" };
    await assert.rejects(other({ ...select, action: "insert", values: [...rows, rows[0]] }), tooMany);
    await other({ ...select, action: "insert", values: rows });
    assert.equal((await other(select)).length, 1000);
    const [extra] = await other({ ...select, action: "insert", values: rows[0] });
    const filters = [{ column: "body", value: "batch" }];
    await assert.rejects(other(select), tooMany);
    await assert.rejects(other({ ...select, action: "update", values: { body: "bad" }, filters }), tooMany);
    await assert.rejects(other({ ...select, action: "delete", filters }), tooMany);
    await other({ ...select, action: "delete", filters: [{ column: "id", value: extra.id }] });
    assert.equal((await other({ ...select, action: "delete", filters })).length, 1000);
    assert.deepEqual(await other(select), []);
  });

  await t.test("large results fail explicitly and narrow projections remain available", async () => {
    const body = "é".repeat(512 * 1024);
    for (let i = 0; i < 2; i++) {
      await other({ ...select, action: "insert", columns: "id", values: Array(5).fill({ body, user: "large" }) });
    }
    const filters = [{ column: "user", value: "large" }];
    await assert.rejects(other({ ...select, filters }), { status: 413, code: "DATA_TOO_LARGE" });
    assert.equal((await other({ ...select, filters, columns: "id" })).length, 10);
    await other({ ...select, action: "delete", filters, columns: "id" });
  });

  async function checkRoles(connection: typeof config, expected: number) {
    const login = new Client({ ...connection, user: "milk_authenticator" });
    await login.connect();
    try {
      const { rows } = await login.query(`SELECT rolname FROM pg_roles
        WHERE rolname LIKE 'milk_role_%' ORDER BY rolname`);
      assert.equal(rows.length, expected);
      const first = rows[0].rolname;
      const path = "milk_data_" + first.slice("milk_role_".length) + ".notes";
      await assert.rejects(login.query("SELECT * FROM " + path), { code: "42501" });
      await assert.rejects(login.query("SELECT * FROM milk.environments"), { code: "42501" });
      await assert.rejects(login.query("SET ROLE milk"), { code: "42501" });
      for (const { rolname } of rows) {
        await login.query("SET ROLE " + rolname);
        await assert.rejects(login.query('SELECT * FROM public."user"'), { code: "42501" });
        await assert.rejects(login.query("SELECT * FROM milk.revisions"), { code: "42501" });
        if (rolname === first) {
          assert.deepEqual((await login.query("SELECT * FROM " + path)).rows, []);
          await assert.rejects(login.query("UPDATE " + path + " SET user_id='other'"), { code: "42501" });
          await assert.rejects(login.query("INSERT INTO " + path + " (id) VALUES (gen_random_uuid())"), { code: "42501" });
          await assert.rejects(login.query("ALTER TABLE " + path + " DISABLE ROW LEVEL SECURITY"), { code: "42501" });
        } else await assert.rejects(login.query("SELECT * FROM " + path), { code: "42501" });
      }
    } finally {
      await login.end();
    }
  }
  await t.test("authenticator and tenant ACLs", () => checkRoles(config, 4));

  const added = structuredClone(schema);
  added.tables.notes.columns.stage = "text";
  added.tables.tasks = { visibility: "team", columns: { label: "text" } };
  const newer = { ...primary, revisionId: "four", query: select };
  await t.test("compatible release, rollback projection and reactivation", async () => {
    await publish("a", "four", "production", added);
    await assert.rejects(query(select), { status: 404 });
    const filters = [{ column: "body", value: "mine" }];
    await Promise.all([
      api.query({ ...newer, query: { ...select, action: "update", filters, values: { stage: "later" } } }),
      api.query({ ...newer, query: { table: "tasks", action: "insert", values: { label: "new" } } }),
    ]);
    assert.equal((await api.query(newer))[0].stage, "later");
    const unsafe = structuredClone(added);
    unsafe.tables.notes.visibility = "team";
    await assert.rejects(publish("a", "bad", "preview", unsafe), { status: 409 });
    unsafe.tables.notes.visibility = "personal";
    unsafe.tables.notes.columns.stage = "boolean";
    await assert.rejects(publish("a", "bad", "production", unsafe), { status: 409 });
    await assert.rejects(publish("a", "bad", "production", schema), { status: 409 });
    await publish("a", "one", "production");
    const acl = await owner.query(`SELECT
      has_column_privilege(role_name, schema_name || '.notes', 'stage', 'SELECT,INSERT,UPDATE') AS hidden,
      has_table_privilege(role_name, schema_name || '.tasks', 'DELETE') AS removed
      FROM milk.environments WHERE app_id = 'a' AND environment = 'production'`);
    assert.deepEqual(acl.rows, [{ hidden: false, removed: false }]);
    assert.equal("stage" in (await query({ ...select, columns: "*" }))[0], false);
    const [edited] = await query({ ...select, action: "update", filters, values: { body: "mine" } });
    assert.equal("stage" in edited, false);
    await assert.rejects(query({ ...select, columns: "stage" }), { status: 400 });
    await assert.rejects(query({ ...select, filters: [{ column: "stage", value: "later" }] }), { status: 400 });
    await assert.rejects(query({ ...select, action: "update", filters, values: { stage: "bad" } }), { status: 400 });
    await assert.rejects(query({ ...select, table: "tasks" }), { status: 400 });
    await publish("a", "four", "production", added);
    assert.equal((await api.query(newer))[0].stage, "later");
  });

  await t.test("disable skips provisioning and historical activation retains physical data", async () => {
    const environment = async () => (await owner.query(`SELECT schema_name, role_name, definition
      FROM milk.environments WHERE app_id = 'a' AND environment = 'production'`)).rows[0];
    const installed = await environment();
    assert.deepEqual(installed.definition, added);
    await publish("a", "disabled", "production", null);
    assert.deepEqual(await environment(), installed);
    await assert.rejects(api.query({ ...newer, revisionId: "disabled" }), { code: "NO_DATABASE" });
    await assert.rejects(api.query(newer), { code: "NO_DATABASE" });

    // Also cover appending the activation before calling the provisioner.
    await store.transaction(async client => {
      const { rows } = await client.query(`UPDATE milk.apps SET version = version + 1, revision_id = 'one'
        WHERE id = 'a' RETURNING version`);
      await client.query("INSERT INTO milk.activations VALUES ('a', $1, 'one', 'alice')", [rows[0].version]);
      await provisionDatabase(client, { ...primary, schema });
    });
    assert.deepEqual(await environment(), installed);
    assert.deepEqual(await query({ ...select, columns: "body" }), [{ body: "mine" }]);
    await assert.rejects(query({ ...select, columns: "stage" }), { status: 400 });
    await publish("a", "four", "production", added);
    assert.equal((await api.query(newer))[0].stage, "later");
    const tasks = await api.query({ ...newer, query: { ...select, table: "tasks", columns: "label" } });
    assert.deepEqual(tasks, [{ label: "new" }]);
  });

  await t.test("rollback permits a fresh preview and promotion based on the active schema", async () => {
    await publish("a", "one", "production");
    const wrongType = structuredClone(schema);
    wrongType.tables.notes.columns.stage = "boolean";
    await assert.rejects(publish("a", "wrong", "preview", wrongType), { status: 409 });
    const wrongVisibility = structuredClone(schema);
    wrongVisibility.tables.tasks = { visibility: "personal", columns: { label: "text" } };
    await assert.rejects(publish("a", "wrong", "preview", wrongVisibility), { status: 409 });

    await publish("a", "fresh", "preview", schema);
    const fresh = { ...primary, revisionId: "fresh", query: select };
    const [row] = await api.query({ ...fresh, environment: "preview" });
    assert.equal(row.body, "fixture");
    assert.equal("stage" in row, false);
    await publish("a", "fresh", "production", schema);
    assert.equal((await api.query(fresh))[0].body, "mine");
    await assert.rejects(api.query({ ...fresh, query: { ...select, columns: "stage" } }), { status: 400 });
    await publish("a", "four", "production", added);
    assert.equal((await api.query(newer))[0].stage, "later");
  });

  for (const pointerFirst of [false, true]) {
    for (const activationFirst of [false, true]) {
      const order = { pointerFirst, activationFirst };
      const label = `pointer ${pointerFirst ? "before" : "after"}, activation ${activationFirst ? "before" : "after"}`;
      await t.test(`production compatibility with ${label} provisioning`, async () => {
        const prefix = `order-${Number(pointerFirst)}${Number(activationFirst)}-`;
        const expanded = prefix + "expanded";
        const reenabled = prefix + "reenabled";
        const promote = (id: string, next: DatabaseSchema | null) =>
          publish("b", id, "production", next, order);
        const request = (revisionId: string, query: DbQuery) => api.query({
          ...primary, appId: "b", revisionId, query,
        });
        const read = (id: string, columns = "stage") => request(id, {
          ...select, columns, filters: [{ column: "body", value: prefix }],
        });

        await promote(expanded, added);
        await request(expanded, { ...select, action: "insert", values: { body: prefix, stage: "saved" } });
        const missingColumn = structuredClone(added);
        delete missingColumn.tables.notes.columns.stage;
        const missingTable = structuredClone(added);
        delete missingTable.tables.tasks;
        for (const incomplete of [missingColumn, missingTable, schema]) {
          await assert.rejects(promote(prefix + "new", incomplete), { status: 409, code: "INCOMPATIBLE_SCHEMA" });
          assert.deepEqual(await read(expanded), [{ stage: "saved" }]);
        }

        // Same schema as the rejected new revision, but "two" was live at version 1.
        await promote("two", schema);
        await assert.rejects(read("two"), { status: 400 });
        await promote(expanded, added);
        assert.deepEqual(await read(expanded), [{ stage: "saved" }]);

        await promote(prefix + "disabled", null);
        await assert.rejects(read(prefix + "disabled"), { code: "NO_DATABASE" });
        const incompatible = structuredClone(schema);
        incompatible.tables.notes.columns.stage = "boolean";
        await assert.rejects(promote(prefix + "bad-type", incompatible), { status: 409 });
        await promote(reenabled, schema);
        assert.deepEqual(await read(reenabled, "body"), [{ body: prefix }]);
        await assert.rejects(read(reenabled), { status: 400 });
        await promote(expanded, added);
        assert.deepEqual(await read(expanded), [{ stage: "saved" }]);
      });
    }
  }

  await t.test("readiness overlap and failed candidate preserve the serving login", async () => {
    const secret = randomBytes(32).toString("hex");
    const serving = await restart(secret);
    const options = { pool: owner, databaseUrl, secret };
    await assert.rejects(startData({ ...options, secret: "" }), { status: 503 });
    const candidate = await startData(options);
    try {
      assert.equal(await serving.ready(), true);
      assert.equal(await candidate.ready(), true);
      for (const service of [serving, candidate]) {
        assert.equal((await service.query(newer))[0].stage, "later");
      }
    } finally {
      await candidate.close();
    }
    await assert.rejects(startData({ ...options, postgrestBin: "/bin/false" }), { status: 503 });
    assert.equal(await serving.ready(), true);
    assert.equal((await serving.query(newer))[0].stage, "later");

    // Existing connections survive password changes. Drop them on the
    // disposable cluster so the original child must authenticate again.
    const admin = new Client({ ...config, user: "postgres" });
    await admin.connect();
    try {
      const { rows } = await admin.query(`SELECT pg_terminate_backend(pid, 5000) AS stopped
        FROM pg_stat_activity WHERE datname = current_database() AND usename = 'milk_authenticator'`);
      assert.ok(rows.length > 0 && rows.every(row => row.stopped));
    } finally {
      await admin.end();
    }
    const deadline = Date.now() + 15_000;
    while (true) {
      await delay(200);
      if (await serving.ready()) {
        const rows = await serving.query(newer).catch(error => {
          if (error.status !== 503) throw error;
          return null;
        });
        if (rows) {
          assert.equal(rows[0].stage, "later");
          break;
        }
      }
      assert.ok(Date.now() < deadline, "Serving PostgREST failed to reconnect");
    }
  });

  await t.test("an early PostgREST exit is retried once before accepting traffic", async t => {
    const root = await mkdtemp(join(tmpdir(), "milk-start-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const bin = join(root, "postgrest");
    await writeFile(bin, `#!/bin/sh
echo $$ >> "${root}/attempts"
if mkdir "${root}/first" 2>/dev/null; then exit 1; fi
exec "${process.env.POSTGREST_BIN || "postgrest"}"
`, { mode: 0o700 });
    const instance = await startData({ pool: owner, databaseUrl, postgrestBin: bin });
    try {
      assert.equal((await readFile(join(root, "attempts"), "utf8")).trim().split("\n").length, 2);
      assert.equal(await instance.ready(), true);
      assert.equal((await instance.query(newer))[0].stage, "later");
    } finally { await instance.close(); }
  });

  await t.test("a killed child is replaced until the service closes", async t => {
    const root = await mkdtemp(join(tmpdir(), "milk-child-"));
    t.after(() => rm(root, { recursive: true }));
    const bin = join(root, "postgrest");
    await writeFile(bin, `#!/bin/sh\necho $$ >> ${root}/pids\nexec ${process.env.POSTGREST_BIN || "postgrest"}\n`,
      { mode: 0o700 });
    const pids = async () => (await readFile(join(root, "pids"), "utf8")).trim().split("\n").map(Number);
    const service = await startData({ pool: owner, databaseUrl, postgrestBin: bin });
    try {
      for (let round = 1; round <= 2; round++) {
        assert.equal((await pids()).length, round);
        process.kill((await pids()).at(-1)!, "SIGKILL");
        const deadline = Date.now() + 10_000;
        do {
          assert.ok(Date.now() < deadline, "PostgREST was not replaced");
          await delay(100);
        } while ((await pids()).length === round || !await service.ready());
        assert.equal((await service.query(newer))[0].stage, "later");
      }
      // Closing during the pause before a restart must cancel it.
      process.kill((await pids()).at(-1)!, "SIGKILL");
      await delay(200);
    } finally {
      await service.close();
    }
    await delay(1500);
    assert.equal((await pids()).length, 3);
    assert.equal(await service.ready(), false);
  });

  await t.test("restart, pg_dump and role-aware restore on a fresh cluster", async () => {
    const relaunched = await restart();
    assert.equal(await api.ready(), false);
    assert.equal((await relaunched.query(newer))[0].stage, "later");
    const recovered = await restore();
    assert.equal(await recovered.api.ready(), true);
    assert.equal((await recovered.api.query(newer))[0].stage, "later");
    assert.deepEqual(await recovered.api.query({ ...newer, actorId: "bob" }), []);
    await checkRoles(recovered.config, 5);
    await recovered.api.close();
    await assert.rejects(startData({
      pool: recovered.owner, databaseUrl: recovered.databaseUrl, postgrestBin: "/missing/postgrest",
    }), { status: 503 });
    await recovered.owner.query("ALTER ROLE milk_authenticator INHERIT");
    await assert.rejects(recovered.restart(), { status: 503 });
  });
});
