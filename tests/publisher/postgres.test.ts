import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { betterAuth } from "better-auth";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { Pool } from "pg";
import { MetadataStore, migrate, type ProvisionDatabase } from "../../apps/server/src/base/index.js";
import { registerPublisher } from "../../apps/server/src/publisher/index.js";
import {
  routes, type Manifest, type Operation, type Output,
} from "../../packages/core/src/index.js";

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

const encode = (value: string) => Buffer.from(value).toString("base64");
const seed = { notes: [{ title: "Preview fixture" }] };
const publicOrigin = "https://milk.example.org";

function project(name: string, schema?: string, connected = true) {
  const manifest: Manifest = { app: "notes", frontend: "web", name };
  if (schema) manifest.services = { database: { schema: "schema.yaml", seed: "seed.json" } };
  if (connected) manifest.connections = {
    search: { connector: "crispy@1", identity: "viewer", allow: ["crispy_find_tenders"] },
  };
  const assets = { "index.html": encode(name), "bundle.bin": "AP8=", "poster.svg": encode("<svg/>") };
  const source = {
    "milk.yaml": encode(JSON.stringify(manifest)), "schema.yaml": encode(schema ?? ""),
    "seed.json": encode(JSON.stringify(seed)),
    "web/index.html": assets["index.html"], "web/poster.svg": assets["poster.svg"],
    "src/ui.tsx": encode("export default () => <p>Été</p>"), "ui.test.ts": encode("export {}"),
    "package-lock.json": encode('{ "lockfileVersion": 3 }\n'), "pnpm-lock.yaml": encode("lockfileVersion: '9.0'"),
    "web/icon.png": "iVBORw0KGgo=", "vite.config.js": encode("export default {}"),
  };
  return { manifest, source, assets };
}

test("publisher with Better Auth sessions and durable PostgreSQL state", async t => {
  const pool = cluster(t);
  const store = new MetadataStore(pool);
  await migrate(pool);
  const app = new Hono();
  const auth = betterAuth({
    database: pool, baseURL: publicOrigin, secret: randomBytes(32).toString("hex"),
    emailAndPassword: { enabled: true },
  });
  async function member(name: string, admin = false) {
    const { response, headers } = await auth.api.signUpEmail({
      body: { name, email: name + "@example.org", password: randomBytes(20).toString("hex") },
      returnHeaders: true,
    });
    const id = response.user.id;
    await pool.query("insert into milk.workspace_members(user_id,is_admin) values ($1,$2)", [id, admin]);
    const cookie = headers.getSetCookie().map(s => s.split(";")[0]).join("; ");
    return { id, cookie };
  }
  async function requireActor(c: Context) {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) throw new HTTPException(401);
    return session.user;
  }
  async function requireAdmin(c: Context) {
    const actor = await requireActor(c);
    const admin = await pool.query("select from milk.workspace_members where user_id=$1 and is_admin", [actor.id]);
    if (!admin.rowCount) throw new HTTPException(403);
    return actor;
  }
  const owner = await member("owner");
  const editor = await member("editor", true);
  const one = "tables: {notes: {visibility: personal, columns: {title: text}}}";
  const two = "tables: {notes: {visibility: personal, columns: {title: text, done: boolean}}}";
  const original = project("First", one);
  const added = project("Second", two, false);
  const disabled = project("Offline", undefined, false);

  // Exercise the injected client's writes and rollback, without implementing the data engine.
  let rejectProduction = false;
  const provisions: Parameters<ProvisionDatabase>[1][] = [];
  const provisionDatabase: ProvisionDatabase = async (client, request) => {
    const { appId, environment, revisionId, schema } = request;
    const revision = await client.query("select from milk.revisions where app_id=$1 and id=$2", [appId, revisionId]);
    assert.equal(revision.rowCount, 1);
    provisions.push(request);
    const key = environment === "preview" ? revisionId : appId;
    await client.query(`insert into milk.environments values ($1,$2,$3,$4,$4,$5)
      on conflict (app_id) where environment='production' do update set revision_id=excluded.revision_id,
      definition=excluded.definition`, [appId, environment, revisionId, key, schema]);
    if (rejectProduction && environment === "production") throw Object.assign(new Error(), { status: 409 });
  };
  registerPublisher(app, { pool, publicOrigin, requireActor, requireAdmin, provisionDatabase });

  function request(cookie: string, operation: Operation, body?: unknown, revision = "") {
    const { method, path } = routes[operation];
    return app.request(path.replace(":slug", "notes").replace(":revisionId", revision), {
      method, headers: { cookie, origin: publicOrigin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }
  async function ok<K extends Operation>(user: typeof owner, operation: K, body?: unknown, revision?: string) {
    const res = await request(user.cookie, operation, body, revision);
    assert.equal(res.status, 200, operation);
    const result = routes[operation].output.safeParse(await res.json());
    if (!result.success) assert.fail(JSON.stringify(result.error.issues));
    return result.data as Output<K>;
  }
  async function denied(user: typeof owner, operation: Operation, status: number, body?: unknown, revision?: string) {
    const res = await request(user.cookie, operation, body, revision);
    assert.equal(res.status, status, operation);
    const data = await res.json();
    assert.deepEqual(Object.keys(data), ["error"]);
    assert.ok(data.error.code && data.error.message);
  }

  assert.equal((await request("", "apps")).status, 401);
  assert.deepEqual(await ok(owner, "apps"), { apps: [] });
  assert.equal((await request(owner.cookie, "inventory")).status, 403);
  await denied(owner, "deploy", 400, { ...original, source: {} });
  rejectProduction = true;
  await denied(owner, "deploy", 409, original);
  assert.deepEqual(await ok(owner, "apps"), { apps: [] });
  rejectProduction = false;
  const first = await ok(owner, "deploy", original);
  assert.equal(first.version, 1);
  assert.equal(first.url, publicOrigin + "/apps/notes");
  assert.equal(first.preview, false);
  await denied(owner, "deploy", 409, original);
  assert.deepEqual((await ok(editor, "apps")).apps, []);
  assert.equal((await ok(editor, "inventory")).apps.length, 1);
  await denied(editor, "checkout", 404);
  await denied(editor, "rollback", 404, { version: 1 }, first.revisionId);
  await denied(owner, "promote", 404, { version: 1 }, "unknown");
  await denied(owner, "promote", 400, { version: 1, assets: {} }, first.revisionId);
  await denied(editor, "detail", 404);
  await denied(editor, "favorite", 404, { favorite: true });
  const { rows: [appRow] } = await pool.query("select id from milk.apps where slug='notes'");
  await pool.query("insert into milk.app_members values ($1,$2,'editor')", [appRow.id, editor.id]);
  await pool.query("insert into milk.user_connections values ($1,'crispy@1','synthetic')", [editor.id]);
  assert.equal((await ok(owner, "detail")).connections[0].status, "disconnected");
  assert.equal((await ok(editor, "detail")).connections[0].status, "ready");
  await ok(editor, "favorite", { favorite: true });
  assert.equal((await ok(owner, "apps")).apps[0].favorite, false);
  assert.equal((await ok(editor, "apps")).apps[0].favorite, true);
  assert.deepEqual(await ok(editor, "checkout"), {
    source: original.source, manifest: original.manifest, version: 1, revisionId: first.revisionId,
  });

  const preview = { ...added, version: 1, preview: true };
  await denied(editor, "deploy", 409, { ...preview, ...project("Unsafe", one.replace("personal", "team")) });
  const a = await ok(editor, "deploy", preview);
  assert.equal((await store.getRevision("notes", a.revisionId))?.authorId, editor.id);
  assert.equal((await store.getRevision("other", a.revisionId)), null);
  const b = await ok(owner, "deploy", preview);
  assert.notEqual(a.revisionId, b.revisionId);
  assert.equal(a.version, 1);
  assert.equal(a.url, first.url + "/preview/" + a.revisionId);
  assert.deepEqual(a.changes, ["- connector search crispy@1 viewer crispy_find_tenders", "+ column notes.done boolean"]);
  const detail = await ok(owner, "detail");
  assert.equal(detail.name, "First");
  assert.equal(detail.members.find(m => m.id === editor.id)?.role, "editor");
  assert.equal(detail.revisions.filter(r => r.preview).length, 2);
  assert.equal((await ok(editor, "detail")).role, "editor");
  await denied(editor, "audit", 403);
  await denied(editor, "promote", 403, { version: 1 }, a.revisionId);
  await denied(editor, "rollback", 403, { version: 1 }, first.revisionId);
  const beforeInvalidRollback = provisions.length;
  await denied(owner, "rollback", 409, { version: 1 }, b.revisionId);
  assert.equal(provisions.length, beforeInvalidRollback);

  rejectProduction = true;
  await denied(owner, "promote", 409, { version: 1 }, a.revisionId);
  assert.equal((await ok(owner, "checkout")).revisionId, first.revisionId);
  assert.equal((await pool.query("select revision_id from milk.environments where environment='production'")).rows[0].revision_id, first.revisionId);
  rejectProduction = false;
  const responses = await Promise.all([a, b].map(r => request(owner.cookie, "promote", { version: 1 }, r.revisionId)));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const winner = routes.promote.output.parse(await responses.find(r => r.ok)!.json());
  assert.equal(winner.version, 2);
  const stale = winner.revisionId === a.revisionId ? b : a;
  assert.deepEqual(await ok(owner, "promote", { version: 1 }, winner.revisionId), winner);
  await denied(owner, "promote", 409, { version: 2 }, stale.revisionId);
  await denied(editor, "deploy", 409, preview);
  assert.deepEqual((await store.getRevision("notes", winner.revisionId))?.assets, added.assets);
  assert.deepEqual((await ok(editor, "checkout")).source, added.source);
  assert.deepEqual((await ok(owner, "detail")).connections, []);
  assert.ok((await ok(owner, "detail")).revisions.find(r => r.id === stale.revisionId)?.preview);
  await denied(owner, "deploy", 409, { ...original, preview: true, version: 2 });

  const beforeDisable = provisions.length;
  const production = () => pool.query("select * from milk.environments where environment='production'");
  const installed = (await production()).rows;
  assert.equal(installed[0].revision_id, winner.revisionId);
  const off = await ok(editor, "deploy", { ...disabled, preview: true, version: 2 });
  await ok(owner, "promote", { version: 2 }, off.revisionId);
  assert.equal(provisions.length, beforeDisable);
  assert.deepEqual((await production()).rows, installed);
  const offline = await ok(owner, "detail");
  assert.equal(offline.database, "disabled");
  assert.deepEqual(offline.tables, []);
  assert.equal((await pool.query("select from milk.environments where environment='production'")).rowCount, 1);
  await pool.query("update milk.app_members set role='viewer' where user_id=$1", [editor.id]);
  await denied(editor, "checkout", 403);
  await denied(editor, "deploy", 403, { ...preview, version: 3 });
  await denied(owner, "rollback", 409, { version: 2 }, first.revisionId);
  const back = await ok(owner, "rollback", { version: 3 }, first.revisionId);
  assert.equal(back.version, 4);
  const rollback = provisions.at(-1)!;
  assert.equal(rollback.revisionId, first.revisionId);
  assert.equal(rollback.environment, "production");
  assert.deepEqual(rollback.schema, { tables: { notes: { visibility: "personal", columns: { title: "text" } } } });
  const previews = provisions.filter(p => p.environment === "preview");
  assert.deepEqual(previews.map(p => p.revisionId), [a.revisionId, b.revisionId]);
  for (const preview of previews) assert.deepEqual(preview.seed, seed);
  const live = provisions.filter(p => p.environment === "production");
  assert.ok(live.some(p => p.revisionId === winner.revisionId));
  assert.ok(live.some(p => p.revisionId === first.revisionId && p !== rollback));
  for (const request of live) assert.equal(Object.hasOwn(request, "seed"), false);
  assert.equal((await ok(owner, "detail")).name, "First");
  assert.deepEqual((await ok(owner, "checkout")).source, original.source);
  const viewer = await ok(editor, "detail");
  assert.equal(viewer.role, "viewer");
  assert.equal(viewer.favorite, true);
  assert.deepEqual([viewer.members, viewer.revisions, viewer.tables], [[], [], []]);
  assert.equal(viewer.connections[0].status, "ready");
  assert.equal((await pool.query("select ciphertext from milk.user_connections where user_id=$1", [editor.id])).rows[0].ciphertext, "synthetic");
  await denied(editor, "checkout", 403);
  await ok(editor, "favorite", { favorite: false });
  const { events } = await ok(owner, "audit");
  assert.equal(events.length, 7);
  assert.equal(events.filter(event => event.action === "promote").length, 2);
  assert.equal(events.find(event => event.action === "deploy")?.details.sha256,
    events.find(event => event.action === "rollback")?.details.sha256);
  assert.equal((await pool.query("select from milk.activations")).rowCount, 4);
  await pool.query("update milk.workspace_members set disabled=true where user_id=$1", [editor.id]);
  await denied(editor, "apps", 403);
  await denied(editor, "deploy", 403, disabled);
});
