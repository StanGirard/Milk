import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, project, query } from "./fixture.js";

test("switching a session isolates even the same app owner, admin and data actor", async t => {
  const { app, owner, invite, pool, api } = await fixture(t);
  const { request } = owner;
  const viewer = await invite("viewer");
  const { token } = await request("tokens", "POST", { name: "original" });
  const { current } = await request("organizations", "POST", { name: "Studio" });
  const path = "apps/notes";
  const input = project("notes");
  const { revisionId } = await request("deploy", "POST", input);
  const draft = await request("deploy", "POST", { ...input, preview: true, version: 1 });
  const appId = (await pool.query("select id from milk.apps where slug='notes'")).rows[0].id;
  const scope = { appId, revisionId, actorId: owner.id, environment: "production" as const, query };
  const runtime = { revisionId, request: { id: "read", op: "db.query", args: query } };
  const grant = path + "/members/" + viewer.id;
  await request(grant, "PUT", { role: "editor" }, 404);
  await request(path + "/audience", "PUT", { organization: true });
  await viewer.request(path, "GET", undefined, 404);
  assert.equal((await viewer.request("organizations?app=notes")).destination, undefined);
  await viewer.request("invites/accept", "POST", { token: (await request("invites", "POST", {})).token });
  await viewer.request("organizations/default/switch", "POST", {});
  assert.equal((await viewer.request("organizations?app=notes")).destination, current);
  await request(path + "/audience", "PUT", { organization: false });
  assert.deepEqual(await viewer.request("organizations?app=notes"), await viewer.request("organizations?app=absent"));
  await request(path + "/audience", "PUT", { organization: true });
  await viewer.request("organizations/" + current + "/switch", "POST", {});
  const { url } = await viewer.request(path + "/frame", "POST", { revisionId });
  assert.equal((await app.request(url)).status, 200);
  assert.deepEqual(await viewer.request(path + "/runtime", "POST", runtime), { id: "read", ok: true, data: [] });
  await request(grant, "PUT", { role: "editor" });
  assert.equal((await request(path)).members.length, 2);
  await viewer.request(path + "/frame", "POST", { revisionId: draft.revisionId });
  await request(path + "/data/notes");
  await assert.rejects(api.query(scope), { status: 404 });
  await assert.rejects(api.query({ ...scope, environment: "preview", revisionId: draft.revisionId }), { status: 404 });
  assert.deepEqual(await api.query({ ...scope, organizationId: current }), []);
  const cli = await app.request("https://milk.example/api/" + path, {
    headers: { authorization: "Bearer " + token },
  });
  assert.equal(cli.status, 404);

  await request("organizations/default/switch", "POST", {});
  const link = await request("organizations?app=notes");
  assert.equal(link.destination, current);
  assert.equal(link.current, "default");
  await request("organizations?app=not.valid", "GET", undefined, 400);
  for (const list of ["apps", "admin/apps"]) assert.deepEqual(await request(list), { apps: [] });
  for (const suffix of ["", "/checkout", "/audit", "/audience", "/cover/" + revisionId, "/data/notes"]) {
    await request(path + suffix, "GET", undefined, 404);
  }
  await request(path + "/favorite", "PUT", { favorite: true }, 404);
  await request(path + "/audience", "PUT", { organization: false }, 404);
  await request(path + "/frame", "POST", { revisionId }, 404);
  await request(path + "/runtime", "POST", runtime, 404);
  const unavailable = await request("deploy", "POST", input, 409);
  assert.equal(unavailable.error.code, "SLUG_TAKEN");
  await request("deploy", "POST", { ...input, preview: true, version: 1 }, 404);
  await request("revisions/" + draft.revisionId + "/promote", "POST", { version: 1 }, 404);
  await request("revisions/" + revisionId + "/rollback", "POST", { version: 1 }, 404);
  await request(grant, "PUT", { role: "viewer" }, 404);
  await request(grant, "DELETE", {}, 404);

  await request("organizations/" + current + "/switch", "POST", {});
  assert.equal((await viewer.request(path)).role, "editor");
  await request(grant, "DELETE", {});
  assert.equal((await viewer.request(path)).role, "viewer");
  await request("members/" + viewer.id, "PATCH", { disabled: true });
  assert.equal((await app.request(url)).status, 404);
  await assert.rejects(api.query({ ...scope, actorId: viewer.id, organizationId: current }), { status: 404 });
});
