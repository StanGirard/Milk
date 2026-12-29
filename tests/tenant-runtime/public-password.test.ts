import assert from "node:assert/strict";
import { test } from "node:test";
import type { Output } from "../../packages/core/src/index.js";
import { fixture, project, query, random } from "./fixture.js";

const origin = "https://milk.example";
const settings = "apps/notes/public-access";
const publicUrl = origin + "/api/public/notes";

test("password links bind visitor assets and scoped live data to a single revocable grant", async t => {
  const { app, owner, invite, pool, api } = await fixture(t);
  const admin = owner.request;
  const secret = random();
  const nextSecret = random();
  const site = project("notes");
  const { revisionId } = await admin("deploy", "POST", site);
  const write = await admin("apps/notes/runtime", "POST", { revisionId, request: {
    id: "1", op: "db.query", args: { ...query, action: "insert", values: { body: "Synthetic" } },
  } });
  assert.equal(write.ok, true);
  const editor = await invite("editor");
  await admin("apps/notes/members/" + editor.id, "PUT", { role: "editor" });
  const grant = { version: 1, revisionId, shareId: null, fields: { notes: ["body"] } };
  await editor.request(settings, "PUT", { ...grant, password: secret }, 403);
  for (const password of ["", "short", " ".repeat(9), "x".repeat(129), "\0invalid", 123]) {
    await admin(settings, "PUT", { ...grant, password }, 400);
  }
  const open = await admin(settings, "PUT", grant);
  const initial = await (await app.request(publicUrl)).json();
  assert.equal((await app.request(initial.url)).status, 200);
  const shared = await admin(settings, "PUT", { ...grant, shareId: open.shareId, password: secret });
  const { shareId } = shared;
  assert.ok(shareId && shareId !== open.shareId);
  assert.equal((await app.request(initial.url)).status, 404);
  assert.equal((await pool.query("select from milk.public_apps where share_id=$1", [open.shareId])).rowCount, 0);
  assert.ok(!JSON.stringify(shared).includes(secret));
  assert.equal("passwordProtected" in shared, false, "legacy settings retain their strict payload");
  const { token } = await admin("tokens", "POST", { name: "Synthetic client" });
  for (const resource of ["apps", "apps/notes", "apps/notes/audience"]) {
    for (const version of ["", "1", "2"]) {
      const response = await app.request(origin + "/api/" + resource, {
        headers: { authorization: "Bearer " + token, ...(version && { "X-Milk-Visibility": version }) },
      });
      assert.equal(response.status, 200);
      const value = await response.json();
      const metadata = resource === "apps" ? value.apps[0] : value;
      assert.equal(metadata.public, version ? true : undefined);
      assert.equal(metadata.passwordProtected, version === "2" ? true : undefined);
    }
  }
  const { rows: [state] } = await pool.query("select app_id,password_hash from milk.protected_apps where share_id=$1", [shareId]);
  assert.ok(state.password_hash && !state.password_hash.includes(secret));
  const read = (cookie = "", url = publicUrl) => app.request(url, { headers: { cookie, "X-Milk-Visibility": "2" } });
  const send = (operation: string, input: object, cookie = "", extra = {}) => app.request(publicUrl + "/" + operation, {
    method: "POST", headers: { cookie, origin, "content-type": "application/json", ...extra }, body: JSON.stringify(input),
  });
  const unlock = (password: string, cookie?: string) => send("unlock", { password }, cookie);
  const visitor = async (password: string, cookie?: string) => {
    const response = await unlock(password, cookie);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control")!, /no-store/);
    const set = response.headers.getSetCookie()[0];
    assert.match(set, /^__Host-milk-visit-notes=/);
    for (const item of ["Secure", "HttpOnly", "SameSite=Lax", "Max-Age=43200", "Path=/"]) assert.ok(set.includes(item));
    assert.deepEqual(await response.json(), { ok: true });
    return set.split(";")[0];
  };
  const runtime = (cookie: string, args: object = query, share = { version: 1, revisionId, shareId }) =>
    send("runtime", { ...share, request: { id: "1", op: "db.query", args } }, cookie);
  const locked = await read();
  assert.equal(locked.status, 401);
  assert.match(locked.headers.get("cache-control")!, /no-store/);
  assert.deepEqual(Object.keys(await locked.json()), ["error"]);
  assert.equal((await send("unlock", { password: secret }, "", { origin: "https://other.example" })).status, 403);
  assert.equal((await send("unlock", { password: secret }, "", { authorization: "Bearer " + random() })).status, 403);
  assert.equal((await unlock(nextSecret)).status, 401);
  assert.equal((await runtime("")).status, 401, "a known grant ID grants no access");
  const cookie = await visitor(secret);
  const snapshot = await (await read(cookie)).json() as Output<"publicApp">;
  assert.equal(snapshot.passwordProtected, true);
  assert.equal("passwordProtected" in await (await app.request(publicUrl, { headers: { cookie } })).json(), false);
  assert.equal(snapshot.shareId, shareId);
  assert.ok(new URL(".", snapshot.url).pathname.length < 512, "Firefox must accept the CSP asset path");
  assert.ok(!JSON.stringify(snapshot).includes(secret));
  assert.equal((await app.request(snapshot.url)).status, 200);
  assert.equal((await app.request(snapshot.url)).status, 200, "cached asset still requires a session");
  assert.equal((await (await runtime(cookie)).json()).data[0].body, "Synthetic");
  assert.equal((await (await runtime(cookie, { ...query, action: "insert", values: { body: "blocked" } })).json()).ok, false);
  assert.equal((await app.request(origin + "/api/apps/notes", { headers: { cookie } })).status, 401);
  await assert.rejects(api.query({ query, appId: state.app_id, actorId: "public", revisionId, publicShare: shareId,
    environment: "production" }), { code: "NO_DATABASE" });
  const other = await admin("deploy", "POST", project("other"));
  await admin("apps/other/public-access", "PUT", { ...grant, revisionId: other.revisionId, password: secret });
  assert.equal((await read(cookie.replace("visit-notes", "visit-other"), origin + "/api/public/other")).status, 401);

  const second = await visitor(secret);
  assert.equal((await send("lock", {}, cookie, { origin: "https://other.example" })).status, 403);
  assert.equal((await send("lock", {}, cookie)).status, 200);
  assert.equal((await read(cookie)).status, 401);
  assert.equal((await app.request(snapshot.url)).status, 404);
  assert.equal((await runtime(cookie)).status, 401);
  assert.equal((await read(second)).status, 200);
  const expired = await (await read(second)).json();
  await pool.query("update milk.visitor_sessions set expires_at=now()-interval '1 minute' where share_id=$1", [shareId]);
  assert.equal((await read(second)).status, 401);
  assert.equal((await app.request(expired.url)).status, 404);
  assert.equal((await runtime(second)).status, 401);

  const valid = await visitor(secret);
  const page = await (await read(valid)).json();
  const restricted = await admin(settings, "PUT", { ...grant, shareId, fields: {} });
  assert.equal((await read(valid)).status, 401);
  assert.equal((await app.request(page.url)).status, 404);
  const retained = await visitor(secret);
  await admin(settings, "PUT", { ...grant, shareId, password: null }, 409);
  const rotated = await admin(settings, "PUT", { ...grant, shareId: restricted.shareId, password: nextSecret });
  assert.equal((await read(retained)).status, 401);
  assert.equal((await unlock(secret)).status, 401);
  const active = await visitor(nextSecret);
  const before = await (await read(active)).json();
  const after = await admin("deploy", "POST", { ...site, version: 1, mode: "publish" });
  assert.equal((await app.request(before.url)).status, 404);
  assert.equal((await read()).status, 401);
  assert.equal((await (await read(active)).json()).version, 2);
  const next = { ...grant, version: 2, revisionId: after.revisionId, shareId: rotated.shareId };
  const reopened = await admin(settings, "PUT", { ...next, password: null });
  assert.equal((await read()).status, 200);
  assert.equal((await unlock(nextSecret)).status, 404);
  const closed = await admin(settings, "PUT", { ...next, shareId: reopened.shareId, password: secret });
  await admin(settings, "PUT", { ...next, shareId: closed.shareId, fields: null });
  assert.equal((await read()).status, 404);
  await admin(settings, "PUT", { ...next, shareId: null, password: secret });
  await visitor(secret);
  await admin("apps/notes/transfer", "POST", { userId: editor.id });
  assert.equal((await read()).status, 404);
  const events = JSON.stringify(await editor.request("apps/notes/audit"));
  assert.ok(![secret, nextSecret, state.password_hash].some(value => events.includes(value)));
  assert.equal((await pool.query("select from milk.visitor_sessions")).rowCount, 0);
});

test("protected links rate-limit incorrect passwords per grant and flush sessions when the owner leaves", async t => {
  const { app, owner, invite, pool } = await fixture(t);
  const user = await invite("owner2");
  const { revisionId } = await user.request("deploy", "POST", project("notes"));
  const password = random();
  const { shareId } = await user.request(settings, "PUT", { revisionId, version: 1, fields: {}, shareId: null, password });
  const attempt = (password: string) => app.request(publicUrl + "/unlock", {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ password }),
  });
  for (let n = 0; n < 10; n++) assert.equal((await attempt(random())).status, 401);
  assert.equal((await attempt(password)).status, 429);
  await pool.query("update milk.protected_apps set reset_at=now()-interval '1 second' where share_id=$1", [shareId]);
  const response = await attempt(password);
  assert.equal(response.status, 200);
  const cookie = response.headers.getSetCookie()[0].split(";")[0];
  const visit = () => app.request(publicUrl, { headers: { cookie } });
  assert.equal((await visit()).status, 200);
  await owner.request("members/" + user.id, "PATCH", { disabled: true });
  assert.equal((await visit()).status, 404);
  await owner.request("members/" + user.id, "PATCH", { disabled: false });
  assert.equal((await visit()).status, 404);
});
