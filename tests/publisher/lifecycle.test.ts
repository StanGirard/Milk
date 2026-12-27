import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { migrate } from "../../apps/server/src/base/index.js";
import { compose } from "../../apps/server/src/composition/app.js";
import { DataError } from "../../apps/server/src/data/index.js";
import { ApiErrorSchema, routes, type DbQuery, type Input, type Operation, type Output } from "../../packages/core/src/index.js";
import { cluster } from "../data/cluster.js";

const random = () => randomBytes(32).toString("hex");
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64");
const publicOrigin = "https://milk.example";
const select: DbQuery = { table: "notes", action: "select" };

function project(app: string, columns: Record<string, string> = { body: "text" }): Input<"deploy"> {
  const manifest = {
    app, frontend: "web", services: { database: { schema: "schema.yaml", seed: "seed.json" } },
  };
  return {
    manifest,
    source: {
      "milk.yaml": encode(manifest), "seed.json": encode({ notes: [{ body: "fixture" }] }),
      "schema.yaml": encode({ tables: { notes: { visibility: "team", columns } } }),
    },
    assets: { "index.html": "YQ==" },
  } as Input<"deploy">;
}

// The assembled service with its database owner, provisioner and PostgREST.
async function fixture(t: TestContext) {
  const { owner: pool, api, restart } = await cluster(t);
  const bootstrapToken = random();
  const app = compose({
    publicOrigin, secret: random(), bootstrapToken, crispyUrl: undefined, databaseUrl: "", port: 443, postgrestBin: "",
  }, pool, api);

  type Params = { slug?: string; userId?: string; revisionId?: string; id?: string };
  function client(headers: Record<string, string>) {
    async function send(operation: Operation, params: Params, input?: unknown) {
      const { method, path } = routes[operation];
      const url = path.replace(/:(\w+)/g, (_, key: keyof Params) => params[key] ?? "notes");
      return app.request(publicOrigin + url, {
        method, headers: { host: "milk.example", "content-type": "application/json", ...headers },
        body: method === "GET" ? undefined : JSON.stringify(input ?? {}),
      });
    }
    async function ok<K extends Operation>(operation: K, params: Params = {}, input?: unknown) {
      const response = await send(operation, params, input);
      const data = await response.json();
      assert.equal(response.status, 200, operation + " " + JSON.stringify(data));
      return routes[operation].output.parse(data) as Output<K>;
    }
    async function denied(status: number, operation: Operation, params: Params = {}, input?: unknown) {
      const response = await send(operation, params, input);
      assert.equal(response.status, status, operation);
      return ApiErrorSchema.parse(await response.json()).error.code;
    }
    return { send, ok, denied };
  }
  async function join(name: string, token: string) {
    const response = await client({ origin: publicOrigin }).send("join", {}, {
      token, name, email: name + "@milk.example", password: random(),
    });
    assert.equal(response.status, 200);
    const cookie = response.headers.getSetCookie().map(item => item.split(";")[0]).join("; ");
    const { user } = routes.join.output.parse(await response.json());
    const browser = client({ origin: publicOrigin, cookie });
    return {
      id: user!.id, ...browser,
      async cli() {
        const { token } = await browser.ok("mintToken", {}, { name: "test" });
        return client({ authorization: "Bearer " + token });
      },
    };
  }
  const owner = await join("owner", bootstrapToken);
  const invite = async (name: string) => join(name, (await owner.ok("invite")).token);
  const one = async (sql: string, ...values: unknown[]) => (await pool.query(sql, values)).rows[0];

  // Physical storage and its registry must match exactly, for every app.
  async function consistent() {
    const { rows } = await pool.query(`select
      (select coalesce(array_agg(nspname::text order by nspname), '{}') from pg_namespace where nspname like 'milk_data_%') as schemas,
      (select coalesce(array_agg(replace(rolname, 'role', 'data') order by rolname), '{}') from pg_roles
        where rolname like 'milk_role_%') as roles,
      (select coalesce(array_agg(schema_name order by schema_name), '{}') from milk.environments
        join milk.apps on id=app_id) as registered,
      (select count(*)::int from pg_auth_members m join pg_roles r on r.oid=m.member
        where r.rolname='milk_authenticator') as members`);
    const { schemas, roles, registered, members } = rows[0];
    assert.deepEqual(schemas, registered);
    assert.deepEqual(roles, registered);
    assert.equal(members, registered.length);
    return registered as string[];
  }
  async function rows(who: Awaited<ReturnType<typeof join>>, slug: string, revisionId: string, args: DbQuery = select) {
    const response = await who.ok("runtime", { slug }, { revisionId, request: { id: "q", op: "db.query", args } });
    assert.ok(response.ok, JSON.stringify(response));
    return response.data as Record<string, unknown>[];
  }
  return { app, pool, api, restart, owner, invite, one, consistent, rows };
}

const counted = ["revisions", "activations", "app_members", "favorites", "app_domains", "environments"];

test("delete removes the app, its history and its databases, then frees the slug", async t => {
  const { app, pool, api, restart, owner, invite, one, consistent, rows } = await fixture(t);
  const editor = await invite("editor");
  const viewer = await invite("viewer");
  const outsider = await invite("outsider");
  const admin = await invite("admin");
  await owner.ok("setMember", { userId: admin.id }, { isAdmin: true });
  const confirm = { confirm: "notes" };

  const first = await owner.ok("deploy", {}, project("notes"));
  const kept = await owner.ok("deploy", {}, project("kept"));
  await owner.ok("grant", { userId: editor.id }, { role: "editor" });
  await owner.ok("grant", { userId: viewer.id }, { role: "viewer" });
  await viewer.ok("favorite", {}, { favorite: true });
  await rows(owner, "notes", first.revisionId, { ...select, action: "insert", values: { body: "private" } });
  await rows(owner, "kept", kept.revisionId, { ...select, action: "insert", values: { body: "other app" } });
  // Enough abandoned previews to need more than one transaction.
  for (let i = 0; i < 12; i++) {
    await editor.ok("deploy", {}, { ...project("notes"), preview: true, version: 1 });
  }
  const second = await editor.ok("deploy", {}, { ...project("notes", { body: "text", done: "boolean" }), preview: true, version: 1 });
  await owner.ok("promote", { revisionId: second.revisionId }, { version: 1 });
  const draft = await editor.ok("deploy", {}, { ...project("notes", { body: "text", done: "boolean" }), preview: true, version: 2 });
  const { id: appId } = await one("select id from milk.apps where slug='notes'");
  await pool.query("insert into milk.app_domains(host,app_id,challenge) values ('notes.example.org',$1,'synthetic')", [appId]);
  assert.equal((await consistent()).length, 16);
  const count = async (table: string) =>
    (await one(`select count(*)::int as n from milk.${table} where app_id=$1`, appId)).n;
  const totals = () => Promise.all(counted.map(count));
  assert.ok((await totals()).every(n => n > 0));

  await t.test("only the owner, with the exact slug", async () => {
    for (const body of [{}, { confirm: "kept" }, { confirm: true }, { confirm: "notes", force: true }]) {
      assert.equal(await owner.denied(400, "deleteApp", {}, body), "CONFIRMATION_REQUIRED");
    }
    await owner.denied(404, "deleteApp", { slug: "absent" }, { confirm: "absent" });
    for (const hidden of [outsider, admin]) await hidden.denied(404, "deleteApp", {}, confirm);
    for (const member of [editor, viewer]) await member.denied(403, "deleteApp", {}, confirm);
    await owner.ok("grant", { userId: admin.id }, { role: "viewer" });
    await admin.denied(403, "deleteApp", {}, confirm);
    // A device token never reaches an app of another organization, even one its user owns.
    const cli = await owner.cli();
    await owner.ok("createOrganization", {}, { name: "Autre" });
    await owner.denied(404, "deleteApp", {}, confirm);
    const elsewhere = await owner.cli();
    await elsewhere.denied(404, "deleteApp", {}, confirm);
    await elsewhere.denied(404, "transfer", {}, { userId: editor.id });
    assert.equal((await cli.ok("detail")).role, "owner");
    await owner.ok("switchOrganization", { id: "default" });
    assert.equal(await count("revisions"), 15);
  });

  await t.test("a failed removal leaves a working app", async () => {
    const { schema_name, role_name } = await one(
      "select schema_name, role_name from milk.environments where app_id=$1 and environment='production'", appId);
    // An unexpected privilege makes DROP ROLE fail after the schema is gone.
    await pool.query(`grant usage on schema milk_rest to ${role_name}`);
    assert.equal(await owner.denied(503, "deleteApp", {}, confirm), "DELETE_FAILED");
    await pool.query(`revoke usage on schema milk_rest from ${role_name}`);
    assert.ok((await consistent()).includes(schema_name));
    assert.deepEqual((await rows(owner, "notes", second.revisionId)).map(row => row.body), ["private"]);
    assert.equal((await owner.ok("detail")).database, "ready");
    // Previews that nobody can open anymore may already be released.
    assert.ok((await totals()).every(n => n > 0));
    const environment = { appId, environment: "preview", actorId: editor.id, query: select } as const;
    assert.equal((await api.query({ ...environment, revisionId: draft.revisionId })).length, 1);
  });

  const { url } = await viewer.ok("frame", {}, { revisionId: second.revisionId });
  const asset = () => app.request(url, { headers: { host: "milk.example" } });
  assert.equal((await asset()).status, 200);
  const runtime = { revisionId: second.revisionId, request: { id: "q", op: "db.query", args: select } };

  await t.test("everything goes at once, including open sessions", async () => {
    await migrate(pool); // A restart must keep both the guard and its exception.
    const cli = await owner.cli();
    assert.deepEqual(await cli.ok("deleteApp", {}, confirm), { ok: true });
    assert.deepEqual(await totals(), counted.map(() => 0));
    assert.equal((await consistent()).length, 1);
    assert.equal((await asset()).status, 404);
    await viewer.denied(404, "runtime", {}, runtime);
    await viewer.denied(404, "frame", {}, { revisionId: second.revisionId });
    for (const operation of ["detail", "checkout", "audit", "audience"] as const) await owner.denied(404, operation);
    await owner.denied(404, "deleteApp", {}, confirm);
    await owner.denied(404, "rollback", { revisionId: first.revisionId }, { version: 2 });
    await assert.rejects(api.query({
      appId, environment: "production", revisionId: second.revisionId, actorId: owner.id, query: select,
    }), { code: "NO_DATABASE" });
    assert.deepEqual((await owner.ok("apps")).apps.map(item => item.slug), ["kept"]);
    assert.deepEqual((await rows(owner, "kept", kept.revisionId)).map(row => row.body), ["other app"]);
  });

  await t.test("the audit trail outlives the app without reaching its successor", async () => {
    const event = await one("select actor_id, details from milk.audit where app_id=$1 and action='app.delete'", appId);
    assert.deepEqual(event, { actor_id: owner.id, details: { slug: "notes", version: 2, ownerId: owner.id } });
    assert.ok(await count("audit") > 10);
    const next = await editor.ok("deploy", {}, project("notes"));
    assert.equal(next.version, 1);
    assert.deepEqual(await rows(editor, "notes", next.revisionId), []);
    assert.deepEqual((await editor.ok("audit")).events.map(item => item.action), ["deploy"]);
    const detail = await editor.ok("detail");
    assert.deepEqual(detail.members.map(member => member.id), [editor.id]);
    assert.equal(detail.revisions.length, 1);
    // Neither the former owner nor an old frame gains access to the new app.
    await owner.denied(404, "detail");
    await editor.denied(404, "runtime", {}, runtime);
    assert.equal((await asset()).status, 404);
    await consistent();
  });

  await t.test("history of any other app stays append-only", async () => {
    const client = await pool.connect();
    try {
      for (const setting of ["", appId]) {
        for (const table of ["revisions", "activations", "audit", "connectors"]) {
          await client.query("begin");
          await client.query("select set_config('milk.deleting_app', $1, true)", [setting]);
          await assert.rejects(client.query(`delete from milk.${table}`), { code: "55000" });
          await client.query("rollback");
        }
        await client.query("begin");
        await client.query("select set_config('milk.deleting_app', $1, true)", [setting]);
        await assert.rejects(client.query("update milk.revisions set changes='[]'"), { code: "55000" });
        await client.query("rollback");
      }
    } finally {
      client.release();
    }
  });

  await t.test("the data service still accepts the cluster after a restart", async () => {
    const service = await restart();
    assert.equal(await service.ready(), true);
  });
});

test("concurrent publishing never resurrects an app or strands a database", async t => {
  const { pool, api, owner, invite, one, consistent, rows } = await fixture(t);
  const editor = await invite("editor");
  const waiting = async (n: number) => {
    for (let i = 0; i < 200; i++) {
      const { blocked } = await one("select count(distinct pid)::int as blocked from pg_locks where not granted");
      if (blocked >= n) return;
      await delay(20);
    }
    assert.fail("Expected a blocked transaction");
  };
  // Queue both requests behind a held lock to fix the order in which they run.
  async function race<A, B>(lock: string, a: () => Promise<A>, b: () => Promise<B>) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(lock);
      const left = a();
      await waiting(1);
      const right = b();
      await waiting(2);
      await client.query("commit");
      return await Promise.all([left, right]);
    } finally {
      client.release();
    }
  }
  const row = "select from milk.apps where slug='notes' for update";
  const remove = async () => (await owner.send("deleteApp", {}, { confirm: "notes" })).status;
  async function publish() {
    const release = await owner.ok("deploy", {}, project("notes"));
    await owner.ok("grant", { userId: editor.id }, { role: "editor" });
    return release;
  }
  const preview = { ...project("notes"), preview: true, version: 1 };

  for (const first of ["delete", "publish"]) {
    for (const [name, prepare] of Object.entries({
      preview: async () => ["deploy", {}, preview] as const,
      promote: async () => ["promote", { revisionId: (await editor.ok("deploy", {}, preview)).revisionId }, { version: 1 }] as const,
      grant: async () => ["grant", { userId: editor.id }, { role: "viewer" }] as const,
      favorite: async () => ["favorite", {}, { favorite: true }] as const,
      transfer: async () => ["transfer", {}, { userId: editor.id }] as const,
    })) {
      await t.test(`${first} first, with ${name}`, async () => {
        await publish();
        const [operation, params, input] = await prepare();
        const other = async () => (await owner.send(operation, params, input)).status;
        const [a, b] = first === "delete" ? await race(row, remove, other) : await race(row, other, remove);
        assert.equal(a, 200);
        // After a transfer the former owner is only an editor.
        const survives = first === "publish" && name === "transfer";
        assert.equal(b, first === "delete" ? 404 : survives ? 403 : 200);
        if (survives) await editor.ok("deleteApp", {}, { confirm: "notes" });
        assert.equal((await pool.query("select from milk.apps")).rowCount, 0);
        assert.equal((await pool.query("select from milk.revisions")).rowCount, 0);
        assert.deepEqual(await consistent(), []);
      });
    }
  }

  await t.test("the slug passes to a waiting first deploy, and a repeated deletion fails", async () => {
    await publish();
    const again = async () => (await editor.send("deploy", {}, project("notes"))).status;
    // The slug is taken until the deletion commits, and free right after it.
    assert.deepEqual(await race("lock table milk.audit in share mode", remove, again), [200, 200]);
    assert.equal((await editor.ok("detail")).version, 1);
    assert.equal((await consistent()).length, 1);
    const twice = async () => (await editor.send("deleteApp", {}, { confirm: "notes" })).status;
    assert.deepEqual(await race(row, twice, twice), [200, 404]);
    assert.deepEqual(await consistent(), []);
  });

  await t.test("a query already past authorization ends with a service error", async () => {
    const { revisionId } = await publish();
    const { id: appId } = await one("select id from milk.apps");
    const [schema] = await consistent();
    const query = () => api.query({ appId, environment: "production", revisionId, actorId: owner.id, query: select })
      .then(() => undefined, (error: unknown) => error);
    const [status, error] = await race(`lock table ${schema}.notes in access exclusive mode`, remove, query);
    assert.equal(status, 200);
    assert.ok(error instanceof DataError, String(error));
    assert.deepEqual(await consistent(), []);
    // The shared data service keeps serving fresh apps.
    const next = await publish();
    assert.deepEqual(await rows(owner, "notes", next.revisionId), []);
  });
});

test("transfer, and administrators standing in for an inactive owner", async t => {
  const { pool, owner: admin, invite, one, consistent, rows } = await fixture(t);
  const author = await invite("author");
  const heir = await invite("heir");
  const other = await invite("other");
  const release = await author.ok("deploy", {}, project("notes"));
  await rows(author, "notes", release.revisionId, { ...select, action: "insert", values: { body: "kept" } });
  await author.ok("grant", { userId: heir.id }, { role: "viewer" });
  const inventory = async () => (await admin.ok("inventory")).apps[0];

  await t.test("the owner hands over and becomes an editor", async () => {
    for (const input of [{}, { userId: "" }, { userId: "a\0" }, { userId: heir.id, role: "owner" }]) {
      await author.denied(400, "transfer", {}, input);
    }
    assert.equal(await author.denied(400, "transfer", {}, { userId: author.id }), "ALREADY_OWNER");
    assert.equal(await author.denied(404, "transfer", {}, { userId: "unknown" }), "MEMBER_NOT_FOUND");
    await heir.denied(403, "transfer", {}, { userId: heir.id });
    for (const hidden of [other, admin]) await hidden.denied(404, "transfer", {}, { userId: hidden.id });
    await pool.query(`insert into public."user"(id,name,email) values ('elsewhere','Elsewhere','elsewhere@milk.example')`);
    await pool.query("insert into milk.organizations(id,name) values ('second','Second')");
    await pool.query("insert into milk.workspace_members(user_id,organization_id) values ('elsewhere','second')");
    await author.denied(404, "transfer", {}, { userId: "elsewhere" });
    await admin.ok("setMember", { userId: other.id }, { disabled: true });
    await author.denied(404, "transfer", {}, { userId: other.id });

    const cli = await author.cli();
    await cli.ok("transfer", {}, { userId: heir.id });
    const detail = await heir.ok("detail");
    assert.deepEqual([detail.role, detail.ownerName], ["owner", "heir"]);
    assert.deepEqual(detail.members.map(({ id, role }) => [id, role]), [[author.id, "editor"], [heir.id, "owner"]]);
    assert.equal((await pool.query("select from milk.app_members where user_id=$1", [heir.id])).rowCount, 0);
    assert.equal((await author.ok("detail")).role, "editor");
    await author.denied(403, "deleteApp", {}, { confirm: "notes" });
    assert.deepEqual((await rows(heir, "notes", release.revisionId)).map(row => row.body), ["kept"]);
    const { events } = await heir.ok("audit");
    assert.deepEqual(events[0].details, { from: author.id, to: heir.id });
    assert.equal(events[0].actorId, author.id);
  });

  await t.test("an administrator acts only while the owner is inactive", async () => {
    assert.equal("ownerDisabled" in await inventory(), false);
    await admin.denied(404, "deleteApp", {}, { confirm: "notes" });
    await admin.ok("setMember", { userId: heir.id }, { disabled: true });
    assert.equal((await inventory()).ownerDisabled, true);
    // The app keeps running for its members. Ownership actions need an administrator.
    assert.equal((await author.ok("apps")).apps[0].slug, "notes");
    assert.equal("ownerDisabled" in await author.ok("detail"), false);
    await rows(author, "notes", release.revisionId);
    await author.denied(403, "transfer", {}, { userId: author.id });
    // Standing in gives no access to code, data or the audit trail.
    for (const operation of ["detail", "checkout", "audit"] as const) await admin.denied(404, operation);
    await admin.denied(404, "transfer", {}, { userId: other.id });
    assert.equal(await admin.denied(400, "transfer", {}, { userId: heir.id }), "ALREADY_OWNER");
    await admin.ok("transfer", {}, { userId: admin.id });
    const detail = await admin.ok("detail");
    assert.equal(detail.role, "owner");
    assert.equal("ownerDisabled" in await inventory(), false);

    // Reactivation restores the membership, never the ownership.
    await admin.ok("setMember", { userId: heir.id }, { disabled: false });
    assert.equal((await one("select owner_id from milk.apps")).owner_id, admin.id);
    assert.equal((await pool.query("select from milk.app_members where user_id=$1", [heir.id])).rowCount, 0);
  });

  await t.test("an administrator with a grant sees the state and can delete", async () => {
    const orphan = await author.ok("deploy", {}, project("orphan"));
    await author.ok("grant", { slug: "orphan", userId: admin.id }, { role: "viewer" });
    assert.equal("ownerDisabled" in await admin.ok("detail", { slug: "orphan" }), false);
    await admin.denied(403, "deleteApp", { slug: "orphan" }, { confirm: "orphan" });
    await admin.ok("setMember", { userId: author.id }, { disabled: true });
    const detail = await admin.ok("detail", { slug: "orphan" });
    assert.deepEqual([detail.role, detail.ownerDisabled, detail.revisions], ["viewer", true, []]);
    await rows(admin, "orphan", orphan.revisionId);
    // Summaries stay readable by CLIs released before this field.
    assert.ok((await admin.ok("apps")).apps.every(item => !("ownerDisabled" in item)));
    await admin.ok("deleteApp", { slug: "orphan" }, { confirm: "orphan" });
    assert.deepEqual((await inventory()).slug, "notes");
    assert.equal((await consistent()).length, 1);
    const event = await one("select actor_id, details from milk.audit where action='app.delete'");
    assert.deepEqual([event.actor_id, event.details.ownerId], [admin.id, author.id]);
  });
});
