import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, project, query } from "./fixture.js";

test("organization audience grants live viewing only and revokes on the next request", async t => {
  const { app, owner, invite, pool, api } = await fixture(t);
  const { request: admin } = owner;
  const { request: viewer, id } = await invite("viewer");
  const editor = await invite("editor");
  const input = project("notes");
  const { revisionId } = await admin("deploy", "POST", input);
  const path = "apps/notes";
  const audience = path + "/audience";
  const cover = path + "/cover/" + revisionId;
  const frame = path + "/frame";
  const runtime = { revisionId, request: { id: "read", op: "db.query", args: query } };
  const appId = (await pool.query("select id from milk.apps where slug='notes'")).rows[0].id;
  const direct = { appId, revisionId, actorId: id, environment: "production" as const, query };

  assert.deepEqual(await admin(audience), { organization: false });
  assert.deepEqual(await viewer("apps"), { apps: [] });
  await viewer(path, "GET", undefined, 404);
  await viewer(frame, "POST", { revisionId }, 404);
  await assert.rejects(api.query(direct), { status: 404 });
  await admin(audience, "PUT", { organization: "true" }, 400);
  await admin(audience, "PUT", { organization: true, extra: true }, 400);
  await admin(path + "/members/" + editor.id, "PUT", { role: "editor" });
  await editor.request(audience, "GET", undefined, 403);
  await editor.request(audience, "PUT", { organization: true }, 403);
  const draft = await editor.request("deploy", "POST", { ...input, preview: true, version: 1 });

  const source = path + "/checkout/" + draft.revisionId;
  assert.deepEqual(await editor.request(source), {
    source: input.source, manifest: input.manifest, baseRevisionId: revisionId, version: 1, revisionId: draft.revisionId,
  });
  await admin(path + "/checkout/" + revisionId, "GET", undefined, 404);
  assert.deepEqual(await admin(audience, "PUT", { organization: true }), { organization: true });
  assert.equal((await editor.request(path)).role, "editor");
  assert.equal((await viewer("apps")).apps[0].role, "viewer");
  assert.deepEqual((await viewer(path)).members, []);
  await viewer(path + "/favorite", "PUT", { favorite: true });
  await viewer(cover);
  for (const suffix of ["checkout", "audit", "audience", "data/notes"]) {
    await viewer(path + "/" + suffix, "GET", undefined, 403);
  }
  await viewer(source, "GET", undefined, 403);
  await viewer(frame, "POST", { revisionId: draft.revisionId }, 403);
  const { url } = await viewer(frame, "POST", { revisionId });
  assert.equal((await app.request(url)).status, 200);
  assert.deepEqual(await viewer(path + "/runtime", "POST", runtime), { ok: true, id: "read", data: [] });

  await admin(audience, "PUT", { organization: false });
  assert.deepEqual(await viewer("apps"), { apps: [] });
  await viewer(cover, "GET", undefined, 404);
  await viewer(path + "/runtime", "POST", runtime, 404);
  assert.equal((await app.request(url)).status, 404);
  await assert.rejects(api.query(direct), { status: 404 });
  await editor.request(path + "/checkout");
  const alternate = await admin("deploy", "POST", { ...input, version: 1, mode: "draft" });
  await admin("revisions/" + alternate.revisionId + "/promote", "POST", { version: 1 });
  await editor.request(source, "GET", undefined, 404);
  await admin(source, "GET", undefined, 404);
  const events = (await admin(path + "/audit")).events;
  assert.deepEqual(events.filter((e: { action: string }) => e.action === "audience.update")
    .map((e: { details: object }) => e.details), [{ organization: false }, { organization: true }]);
});
