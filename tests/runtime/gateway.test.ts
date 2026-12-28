import assert from "node:assert/strict";
import { test } from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
import { encoded, fixture } from "./fixture.js";

test("authenticated gateway and revision-scoped assets", async t => {
  const origin = "http://localhost:3000";
  const { app, pool, store, owner, joinMember, queries, calls } = await fixture(t, origin, encoded({
    "index.html": "<h1>Live</h1>", "dir/a b.js": "export default 42", "empty.css": "",
    "large.js": "console.log(42);\n".repeat(1024),
    ".hidden.js": "hidden", "archive.tgz": "archive", "debug.js.map": "source map",
  }));
  const viewer = await joinMember("viewer");
  const editor = await joinMember("editor");
  const admin = await joinMember("admin");
  await pool.query("insert into milk.app_members values ('a',$1,'viewer'),('a',$2,'editor')",
    [viewer.actor.id, editor.actor.id]);

  const post = (cookie: string, path: string, body: unknown, extra = {}) =>
    app.request(origin + "/api/apps/" + path, {
      method: "POST", headers: { cookie, origin, "Content-Type": "application/json", ...extra },
      body: JSON.stringify(body),
    });
  const frame = (cookie: string, revisionId = "live") => post(cookie, "notes/frame", { revisionId });
  const user = { id: "1", op: "auth.user", args: {} };
  const query = { id: "2", op: "db.query", args: { table: "notes", action: "select" } };
  const call = { id: "3", op: "connections.call", args: { alias: "demo", tool: "list", input: {} } };
  const runtime = (cookie: string, request: unknown, revisionId = "live", extra = {}) =>
    post(cookie, "notes/runtime", { request, revisionId }, extra);
  const studio = (cookie: string, table = "notes") =>
    app.request(origin + "/api/apps/notes/data/" + table, { headers: { cookie } });

  await t.test("session, owner and membership checks precede delegation", async () => {
    assert.equal((await frame("")).status, 401);
    const proxied = await app.request("http://upstream.invalid/api/apps/notes/frame", {
      method: "POST", headers: {
        cookie: owner.cookie, origin, "Content-Type": "application/json", "X-Forwarded-Host": "untrusted.invalid",
      }, body: JSON.stringify({ revisionId: "live" }),
    });
    assert.equal(new URL((await proxied.json()).url).origin, origin);
    assert.equal((await frame(admin.cookie)).status, 404);
    assert.equal((await frame(viewer.cookie, "preview")).status, 403);
    assert.equal((await frame(owner.cookie, "preview")).status, 200);
    assert.equal((await frame(editor.cookie, "preview")).status, 200);
    assert.equal((await frame(owner.cookie, "separate")).status, 404);
    assert.equal((await runtime(viewer.cookie, query, "preview")).status, 403);
    assert.equal((await runtime(viewer.cookie, user, "live", { origin: "null" })).status, 403);
    assert.equal((await runtime(owner.cookie, user, "live", { "X-Milk-Version": "2" })).status, 409);
    assert.equal((await runtime(owner.cookie, user, "live", { "X-Milk-Environment": "preview" })).status, 409);
    assert.equal((await post(owner.cookie, "notes/runtime", { request: user, revisionId: "live", actorId: "x" })).status, 400);
    assert.equal((await runtime(owner.cookie, { ...query, args: { ...query.args, schema: "x" } })).status, 400);
    const response = await runtime(viewer.cookie, user);
    assert.equal(response.headers.has("access-control-allow-origin"), false);
    assert.deepEqual(await response.json(), { id: "1", ok: true, data: viewer.actor });
    assert.equal(queries.length, 0);
  });

  await t.test("actor preconditions reject a switched session before issuance or delegation", async () => {
    const pinned = { "X-Milk-Actor": owner.actor.id };
    const issue = (cookie: string, actor = pinned) => post(cookie, "notes/frame", { revisionId: "live" }, actor);
    assert.equal((await issue(owner.cookie)).status, 200);
    assert.deepEqual(await (await runtime(owner.cookie, user, "live", pinned)).json(),
      { id: "1", ok: true, data: owner.actor });
    // Both accounts may run this revision, but a player cannot change actors.
    assert.equal((await issue(editor.cookie)).status, 409);
    for (const request of [user, query, call]) {
      const denied = await runtime(editor.cookie, request, "live", pinned);
      assert.equal(denied.status, 409);
      assert.equal((await denied.json()).error.code, "STALE_REVISION");
    }
    assert.equal(queries.length, 0);
    assert.equal(calls.length, 0);
    assert.equal((await issue("")).status, 401);
    assert.equal((await runtime(admin.cookie, user, "live", pinned)).status, 404);
    assert.equal((await issue(viewer.cookie, { "X-Milk-Actor": "" })).status, 409);
    assert.equal((await frame(editor.cookie)).status, 200);
    assert.deepEqual(await (await runtime(editor.cookie, user)).json(),
      { id: "1", ok: true, data: editor.actor });
  });

  await t.test("trusted operation scope, empty results and safe failures", async () => {
    assert.equal((await studio(viewer.cookie)).status, 403);
    assert.equal((await studio(editor.cookie, "bad.table")).status, 400);
    assert.deepEqual(await (await studio(editor.cookie)).json(), { rows: [] });
    assert.deepEqual(await (await runtime(editor.cookie, query, "preview")).json(), { id: "2", ok: true, data: [] });
    const scope = { appId: "a", actorId: editor.actor.id, query: query.args };
    assert.deepEqual(queries, [
      { ...scope, environment: "production", revisionId: "live" },
      { ...scope, environment: "preview", revisionId: "preview" },
    ]);
    const disabled = await post(owner.cookie, "other/runtime", { request: query, revisionId: "separate" });
    assert.equal((await disabled.json()).error.code, "FORBIDDEN");
    assert.equal(queries.length, 2);
    for (const change of [{ tool: "delete" }, { alias: "constructor" }]) {
      const denied = await runtime(viewer.cookie, { ...call, args: { ...call.args, ...change } });
      assert.equal((await denied.json()).error.code, "FORBIDDEN");
    }
    assert.deepEqual(await (await runtime(viewer.cookie, call)).json(), { id: "3", ok: true, data: { items: [] } });
    assert.deepEqual(calls, [{ appId: "a", actorId: viewer.actor.id, environment: "production",
      revisionId: "live", call: call.args }]);
    const failure = await runtime(owner.cookie, { ...call, args: { ...call.args, input: { fail: true } } });
    assert.deepEqual(await failure.json(), {
      id: "3", ok: false, error: { code: "UNAVAILABLE", message: "Service indisponible." },
    });
    const broken = await studio(owner.cookie, "broken");
    assert.equal(broken.status, 409);
    assert.doesNotMatch(await broken.text(), /diagnostic/);
  });

  await t.test("a deploy holding the app lock never stalls its players or drains the pool", async () => {
    const { url } = await (await frame(viewer.cookie)).json();
    const loads = await store.transaction(async db => {
      await db.query("select from milk.apps where id='a' for update");
      // More than one pool's worth of requests, as for a page with many assets.
      const pending = Promise.all(Array.from({ length: 12 }, () => app.request(url)));
      return Promise.race([pending, delay(3000, null)]);
    });
    assert.deepEqual(loads?.map(response => response.status), Array(12).fill(200));
  });

  await t.test("asset access expires independently of the session", async t => {
    const { url } = await (await frame(owner.cookie)).json();
    assert.equal((await app.request(url)).status, 200);
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    t.mock.timers.tick(301_000);
    assert.equal((await app.request(url)).status, 404);
    assert.equal((await runtime(owner.cookie, user)).status, 200);
  });

  await t.test("asset bearer has no API authority and is bound to member and version", async () => {
    const { url } = await (await frame(viewer.cookie)).json();
    const get = (path: string, headers = {}) => app.request(new URL(path, url), { headers });
    const doc = await get("index.html");
    assert.match(doc.headers.get("content-security-policy")!, /sandbox allow-scripts;/);
    assert.doesNotMatch(doc.headers.get("content-security-policy")!, /allow-same-origin/);
    assert.match(doc.headers.get("cache-control")!, /no-store/);
    assert.equal(doc.headers.get("referrer-policy"), "no-referrer");
    assert.equal(await doc.text(), "<h1>Live</h1>");
    const script = await get("dir/a%20b.js?v=2", { origin: "null" });
    assert.equal(script.headers.get("access-control-allow-origin"), "*");
    assert.equal(script.headers.has("access-control-allow-credentials"), false);
    assert.equal(await script.text(), "export default 42");
    assert.equal((await get("empty.css")).status, 200);
    assert.equal((await get("dir/a%20b.js", { "Service-Worker": "script" })).status, 403);
    for (const path of ["private.js", "separate.js", "preview.js", ".hidden.js", "debug.js.map",
      "%2e%2e%2fprivate.js", "archive.tgz", "bad%ZZ.js"]) {
      assert.equal((await get(path)).status, 404);
    }
    for (const [encoding, decompress] of [["br", brotliDecompressSync], ["gzip", gunzipSync]] as const) {
      for (const path of ["large.js", "large.js?v=2"]) {
        const response = await get(path, { "Accept-Encoding": encoding });
        assert.equal(response.headers.get("content-encoding"), encoding);
        assert.equal(response.headers.get("vary"), "Accept-Encoding");
        assert.match(response.headers.get("cache-control")!, /private, no-store/);
        assert.equal(response.headers.get("etag"), null);
        const body = Buffer.from(await response.arrayBuffer());
        assert.ok(body.byteLength < 512);
        assert.equal(decompress(body).toString(), "console.log(42);\n".repeat(1024));
      }
    }
    const token = new URL(url).pathname.split("/")[2];
    assert.equal((await app.request(url.replace(token, "x" + token))).status, 404);
    assert.equal((await runtime("", user, "live", { authorization: "Bearer " + token })).status, 401);
    await pool.query("delete from milk.app_members where user_id=$1", [viewer.actor.id]);
    assert.equal((await get("index.html")).status, 404);
    assert.equal((await get("large.js", { "Accept-Encoding": "br" })).status, 404);
    assert.equal((await runtime(viewer.cookie, user)).status, 404);

    const preview = await (await frame(editor.cookie, "preview")).json();
    const live = await (await frame(owner.cookie)).json();
    await store.transaction(async db => {
      await db.query("insert into milk.activations values ('a',2,'preview',$1)", [owner.actor.id]);
      await db.query("update milk.apps set revision_id='preview', version=2 where id='a'");
    });
    assert.equal((await app.request(live.url)).status, 409);
    assert.equal((await app.request(preview.url)).status, 404);
    assert.equal((await runtime(owner.cookie, query)).status, 409);
    assert.equal((await runtime(editor.cookie, query, "preview", { "X-Milk-Environment": "preview" })).status, 409);
    assert.equal((await runtime(editor.cookie, user, "preview")).status, 200);
    await store.transaction(async db => {
      await db.query("insert into milk.activations values ('a',3,'live',$1)", [owner.actor.id]);
      await db.query("update milk.apps set revision_id='live', version=3 where id='a'");
    });
    assert.equal((await app.request(live.url)).status, 404);
    assert.equal((await runtime(owner.cookie, user, "live", { "X-Milk-Version": "1" })).status, 409);
    assert.equal((await runtime(owner.cookie, user, "live", { "X-Milk-Version": "3" })).status, 200);
    assert.equal((await frame(owner.cookie, "preview")).status, 409);
    await pool.query("update milk.workspace_members set disabled=true where user_id=$1", [editor.actor.id]);
    assert.equal((await runtime(editor.cookie, user)).status, 404);
  });
});
