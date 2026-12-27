// Composition check for a tree containing the identity and data modules.
// The data suite boots its own non-superuser owner and local PostgREST.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { registerAuth } from "../../apps/server/src/auth/index.js";
import { MetadataStore } from "../../apps/server/src/base/index.js";
import { provisionDatabase } from "../../apps/server/src/data/index.js";
import { registerRuntime } from "../../apps/server/src/runtime/index.js";
import { cluster } from "../data/cluster.js";

test("invited editor and owner through the gateway and PostgREST", async t => {
  const { owner: pool, api } = await cluster(t);
  const random = () => randomBytes(32).toString("hex");
  const options = { pool, publicOrigin: "http://localhost:3000", secret: random() };
  const bootstrapToken = random();
  const app = new Hono();
  const { requireActor } = registerAuth(app, { ...options, bootstrapToken });
  registerRuntime(app, {
    ...options, requireActor, query: api.query,
    connections: { call: async () => assert.fail("No connections configured") },
  });
  async function request(path, cookie, input, method = "POST", status = 200) {
    const res = await app.request(options.publicOrigin + "/api/" + path, {
      method, headers: { origin: options.publicOrigin, cookie, "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    assert.equal(res.status, status, path);
    return res;
  }
  async function join(name, token) {
    const res = await request("join", "", { name, token, email: name + "@example.org", password: random() });
    const cookie = res.headers.getSetCookie().map(item => item.split(";")[0]).join("; ");
    return { cookie, id: (await res.json()).user.id };
  }
  const owner = await join("owner", bootstrapToken);
  const invite = await request("invites", owner.cookie, {});
  const editor = await join("editor", (await invite.json()).token);
  const schema = { tables: { notes: { visibility: "personal", columns: { body: "text" } } } };
  const manifest = { app: "notes", frontend: "web", services: { database: { schema: "schema.yaml" } } };
  const source = { "schema.yaml": Buffer.from(JSON.stringify(schema)).toString("base64") };
  await new MetadataStore(pool).transaction(async db => {
    await db.query(`insert into milk.apps(id,slug,name,owner_id,revision_id)
      values ('a','notes','Notes',$1,'live')`, [owner.id]);
    for (const revisionId of ["live", "draft"]) {
      await db.query(`insert into milk.revisions(id,app_id,author_id,base_version,manifest,source,assets)
        values ($1,'a',$2,$3,$4,$5,$6)`, [revisionId, owner.id, revisionId === "live" ? 0 : 1,
        manifest, source, { "index.html": Buffer.from(revisionId).toString("base64") }]);
      await provisionDatabase(db, {
        appId: "a", environment: revisionId === "live" ? "production" : "preview",
        actorId: owner.id, revisionId, schema, seed: { notes: [{ body: "sample" }] },
      });
      if (revisionId === "live") {
        await db.query("insert into milk.activations values ('a',1,'live',$1)", [owner.id]);
      }
    }
  });
  const grant = "apps/notes/members/" + editor.id;
  await request(grant, owner.cookie, { role: "editor" }, "PUT");
  const studio = async actor =>
    (await (await request("apps/notes/data/notes", actor.cookie, undefined, "GET")).json()).rows;
  async function query(actor, revisionId, args) {
    const res = await request("apps/notes/runtime", actor.cookie, {
      revisionId, request: { id: "1", op: "db.query", args: { table: "notes", ...args } },
    });
    const result = await res.json();
    assert.equal(result.ok, true, result.error?.code);
    return result.data;
  }
  assert.deepEqual(await studio(owner), []);
  assert.deepEqual(await query(owner, "draft", { action: "select", columns: "body" }), [{ body: "sample" }]);
  const rows = await query(editor, "live", { action: "insert", values: { body: "private" } });
  assert.equal(rows[0].user_id, editor.id);
  assert.deepEqual(await studio(owner), []);
  assert.deepEqual(await studio(editor), rows);
  assert.deepEqual(await query(editor, "draft", { action: "select" }), []);
  const frame = await request("apps/notes/frame", editor.cookie, { revisionId: "live" });
  const { url } = await frame.json();
  assert.equal(await (await app.request(url)).text(), "live");
  await request(grant, owner.cookie, {}, "DELETE");
  assert.equal((await app.request(url)).status, 404);
  await request("apps/notes/data/notes", editor.cookie, undefined, "GET", 404);
});
