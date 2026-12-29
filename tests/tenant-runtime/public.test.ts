import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, lookup, project, query } from "./fixture.js";

test("busy public dashboards keep independent watch limits and release capacity on disconnect", async t => {
  const { app, owner: { request }, pool, api } = await fixture(t);
  const origin = "https://milk.example";
  async function share(slug: string) {
    const { revisionId } = await request("deploy", "POST", project(slug));
    const { shareId } = await request("apps/" + slug + "/public-access", "PUT",
      { revisionId, version: 1, shareId: null, fields: { notes: ["body"] } });
    const { rows: [{ id: appId }] } = await pool.query("select id from milk.apps where slug=$1", [slug]);
    return { appId, revisionId, publicShare: shareId, actorId: "public", table: "notes", environment: "production" as const };
  }
  const first = await share("first");
  const second = await share("second");
  const controllers = Array.from({ length: 33 }, () => new AbortController());
  const waits = controllers.map(({ signal }) => api.watch({ ...first, cursor: "0" }, signal));
  const initial = new AbortController().signal;
  try {
    // The first result is the overflow response. All 32 slots are still occupied.
    await assert.rejects(Promise.race(waits), { code: "PUBLIC_WATCH_LIMIT" });
    assert.deepEqual(await api.watch(second, initial), { cursor: "0" });
    await assert.rejects(api.watch({ ...first, table: "unshared" }, initial), { code: "INVALID_DATA" });
    const busy = await app.request(origin + "/api/public/first/runtime", {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ shareId: first.publicShare, revisionId: first.revisionId, version: 1,
        request: { id: "watch", op: "db.watch", args: { table: "notes" } } }),
    });
    assert.equal(busy.status, 200);
    assert.equal((await busy.json()).error.code, "PUBLIC_WATCH_LIMIT");
  } finally {
    for (const controller of controllers) controller.abort();
    await Promise.allSettled(waits);
  }
  assert.deepEqual(await api.watch(first, initial), { cursor: "0" });
});

test("public apps require owner consent and expose only selected live team fields, even after an upgrade", async t => {
  const { app, owner, invite, pool, api } = await fixture(t);
  const { request: admin } = owner;
  const editor = await invite("editor");
  const outsider = await invite("member");
  const origin = "https://milk.example";
  const path = "apps/notes";
  const settings = path + "/public-access";
  const input = project("notes");
  function schema(columns: Record<string, string>) {
    return Buffer.from(JSON.stringify({ tables: {
      notes: { visibility: "team", columns },
      private_notes: { visibility: "personal", columns: { body: "text" } },
      reports: { visibility: "report", columns: { total: "number" } },
    }})).toString("base64");
  }
  const columns = { body: "text", amount: "number", comment: "text" };
  input.source["schema.yaml"] = schema(columns);
  const { revisionId } = await admin("deploy", "POST", input);
  const draft = await admin("deploy", "POST", { ...input, version: 1, mode: "draft" });
  const appId = (await pool.query("select id from milk.apps where slug='notes'")).rows[0].id;
  await admin(path + "/members/" + editor.id, "PUT", { role: "editor" });
  await editor.request(settings, "GET", undefined, 403);
  await outsider.request(path, "GET", undefined, 404);
  const insert = { ...query, action: "insert", values: { body: "OK", amount: 27, comment: "hidden" } };
  const write = await admin(path + "/runtime", "POST", { revisionId, request: { id: "1", op: "db.query", args: insert } });
  assert.equal(write.ok, true);
  const initial = await admin(settings);
  assert.equal(initial.shareId, null);
  assert.deepEqual(Object.keys(initial.available), ["notes"]);
  const grant = { revisionId, version: 1, shareId: null, fields: { notes: ["body", "amount"] } };
  const url = origin + "/api/public/notes";
  assert.equal((await app.request(url)).status, 404);
  await editor.request(settings, "PUT", grant, 403);
  await admin(settings, "PUT", { ...grant, revisionId: draft.revisionId }, 409);
  for (const fields of [{ reports: ["total"] }, { private_notes: ["body"] }, { notes: ["user_id"] },
    { notes: ["missing"] }, { notes: ["body", "body"] }, { notes: [] }]) {
    await admin(settings, "PUT", { ...grant, fields }, 400);
  }
  const shared = await admin(settings, "PUT", grant);
  assert.ok(shared.shareId);
  await admin(settings, "PUT", grant, 409);
  const get = async () => {
    const response = await app.request(url);
    assert.equal(response.status, 200);
    return response.json();
  };
  const live = await get();
  assert.deepEqual(Object.keys(live).sort(), ["name", "revisionId", "shareId", "slug", "url", "version"]);
  assert.equal(live.revisionId, revisionId);
  assert.equal((await app.request(live.url)).status, 200);
  assert.equal((await app.request(origin + "/api/" + path)).status, 401);
  assert.equal((await app.request(origin + "/api/" + path + "/checkout")).status, 401);
  await outsider.request(path + "/frame", "POST", { revisionId }, 404);
  const call = async (op: string, args: object, page = live, status = 200) => {
    const { shareId, version, revisionId } = page;
    const response = await app.request(url + "/runtime", { method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ shareId, revisionId, version, request: { op, args, id: "1" } }),
    });
    assert.equal(response.status, status, op);
    return response.json();
  };
  await call("auth.user", {}, { ...live, revisionId: draft.revisionId }, 404);
  assert.deepEqual((await call("auth.user", {})).data, { id: "public", name: "Visiteur", email: "", publicFields: grant.fields });
  assert.deepEqual((await call("services.status", {})).data, { environment: "production", email: "off", storage: "off" });
  assert.equal((await call("env.get", { name: "SITE_TITLE" })).data, null);
  assert.equal((await call("connections.call", lookup)).ok, false);
  assert.equal((await call("api.call", { name: "balance", input: {} })).ok, false);
  assert.equal((await call("storage.list", {})).ok, false);
  assert.equal((await call("email.send", { to: "team@example.org", subject: "Hello", text: "Hello" })).ok, false);
  const rows = await call("db.query", query);
  assert.equal(rows.ok, true);
  assert.deepEqual(Object.keys(rows.data[0]).sort(), ["amount", "body", "created_at", "id"]);
  assert.equal(rows.data[0].body, "OK");
  const aggregate = { table: "notes", action: "aggregate", metrics: { revenue: { op: "sum", column: "amount" } } };
  assert.deepEqual((await call("db.query", aggregate)).data, [{ revenue: 27 }]);
  const describe = { table: "notes", action: "describe" };
  assert.deepEqual((await call("db.query", describe)).data, [{ visibility: "team", columns: { body: "text", amount: "number" } }]);
  const browse = { table: "notes", action: "browse", browse: { columns: ["body"], limit: 1, offset: 0 } };
  assert.deepEqual((await call("db.query", browse)).data, [{ body: "OK" }]);
  const series = { table: "notes", action: "series", series: { mode: "metric", operation: "latest", column: "amount" } };
  assert.equal((await call("db.query", series)).data[0].value, 27);
  assert.ok((await call("db.watch", { table: "notes" })).data.cursor);
  assert.equal((await call("db.watch", { table: "private_notes" })).ok, false);
  for (const args of [insert, { ...query, table: "reports" }, { ...query, table: "private_notes" },
    { ...describe, table: "private_notes" }, { ...describe, table: "reports" },
    { ...series, table: "reports" }, { ...browse, browse: { ...browse.browse, columns: ["comment"] } },
    { ...browse, browse: { ...browse.browse, columns: ["user_id"] } },
    { ...query, columns: "user_id" }, { ...query, columns: "comment" }, { ...aggregate, groupBy: "user_id" },
    { ...aggregate, groupBy: "comment" }, { ...query, filters: [{ column: "comment", value: "hidden" }] },
    { ...query, page: { order: [{ column: "user_id", ascending: true }], limit: 1, offset: 0 } }]) {
    assert.equal((await call("db.query", args)).ok, false);
  }
  const scope = { appId, actorId: "public", publicShare: shared.shareId, environment: "production" as const, revisionId };
  await assert.rejects(api.query({ ...scope, query: { ...query, action: "insert", values: { body: "refused" } } }), { status: 403 });
  await assert.rejects(api.query({ ...scope, query, environment: "preview" }), { status: 403 });

  input.source["schema.yaml"] = schema({ ...columns, extra: "text" });
  await admin("deploy", "POST", { ...input, version: 1, mode: "publish" });
  assert.equal((await app.request(live.url)).status, 404);
  await call("db.query", query, live, 404);
  const second = await get();
  assert.equal(second.version, 2);
  assert.equal((await call("db.query", { ...query, columns: "extra" }, second)).ok, false);
  assert.deepEqual((await call("db.query", query, second)).data, rows.data);
  assert.deepEqual((await call("db.query", describe, second)).data[0].columns, { body: "text", amount: "number" });
  const next = { version: 2, revisionId: second.revisionId, shareId: second.shareId };
  const siteOnly = await admin(settings, "PUT", { ...next, fields: {} });
  const third = await get();
  assert.notEqual(third.shareId, second.shareId);
  assert.equal((await app.request(second.url)).status, 404);
  assert.equal((await call("db.query", query, third)).ok, false);
  await admin(settings, "PUT", { ...next, shareId: siteOnly.shareId, fields: null });
  assert.equal((await app.request(third.url)).status, 404);
  assert.equal((await app.request(url)).status, 404);
  await call("auth.user", {}, third, 404);
  await admin(settings, "PUT", { ...next, shareId: null, fields: {} });
  assert.equal((await app.request(third.url)).status, 404);
  await admin(path + "/transfer", "POST", { userId: editor.id });
  assert.equal((await app.request(url)).status, 404);
  assert.equal((await editor.request(settings)).shareId, null);
  const events = (await editor.request(path + "/audit")).events as { action: string }[];
  assert.equal(events.filter(item => item.action === "public.update").length, 4);
});
