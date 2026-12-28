import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, project } from "./fixture.js";

test("app problems are grouped per revision and visible to editors only", { timeout: 60_000 }, async t => {
  const { owner, invite, pool } = await fixture(t);
  const viewer = await invite("viewer");
  const outsider = await invite("outsider");
  const { manifest, ...files } = project("journal");
  const live = await owner.request("deploy", "POST", { manifest, ...files });
  await owner.request("apps/journal/members/" + viewer.id, "PUT", { role: "viewer" });

  const run = (request: object, actor = owner, revisionId = live.revisionId) =>
    actor.request("apps/journal/runtime", "POST", { revisionId, request: { id: "1", ...request } });
  const report = (args: object, actor = owner, revisionId?: string) => run({ op: "app.report", args }, actor, revisionId);
  const problems = async () => (await owner.request("apps/journal/problems")).problems;
  assert.deepEqual(await problems(), []);

  const asset = "https://milk.example/_milk/eyJhbGciOiJkaXIi.secret/app.js";
  for (const actor of [owner, viewer, viewer]) {
    assert.deepEqual(await report({ message: `TypeError: x\n in ${asset}`, file: asset, line: 7 }, actor),
      { id: "1", ok: true, data: null });
  }
  const [grouped, ...rest] = await problems();
  assert.equal(rest.length, 0);
  assert.ok(Date.parse(grouped.lastSeenAt));
  assert.deepEqual({ ...grouped, lastSeenAt: "" },
    { revisionId: live.revisionId, message: "TypeError: x in app.js", file: "app.js", line: 7, count: 3, lastSeenAt: "" });
  assert.doesNotMatch(JSON.stringify((await pool.query("SELECT * FROM milk.app_problems")).rows), /secret|_milk/);

  // Mistakes the server rejects are recorded even when the app hides the error.
  for (const [op, args] of [
    ["db.query", { table: "notes", action: "select", columns: "absent" }],
    ["db.query", { table: "notes", action: "insert", values: { absent: "private text" } }],
    ["db.query", { table: "absent", action: "select" }],
    ["connections.call", { alias: "directory", tool: "erase", input: {} }],
  ] as const) assert.equal((await run({ op, args })).ok, false);
  const messages = (await problems()).map((item: { message: string }) => item.message);
  for (const expected of [/select on "notes" rejected/, /insert on "notes" rejected/, /select on "absent" rejected/,
    /directory\.erase rejected: FORBIDDEN/]) assert.ok(messages.some((text: string) => expected.test(text)), String(expected));
  assert.doesNotMatch(messages.join(), /private text/);

  await owner.request("apps/absent/problems", "GET", undefined, 404);
  await viewer.request("apps/journal/problems", "GET", undefined, 403);
  await outsider.request("apps/journal/problems", "GET", undefined, 404);
  await outsider.request("apps/journal/runtime", "POST",
    { revisionId: live.revisionId, request: { id: "1", op: "app.report", args: { message: "x" } } }, 404);
  for (const args of [{}, { message: "" }, { message: "x".repeat(1001) }, { message: "x", line: 0 }, { message: "x", user: "y" }]) {
    await owner.request("apps/journal/runtime", "POST",
      { revisionId: live.revisionId, request: { id: "1", op: "app.report", args } }, 400);
  }

  // A preview has its own list. Publishing it starts the live version afresh.
  const next = await owner.request("deploy", "POST", { manifest, ...files, preview: true, version: 1 });
  await report({ message: "Only in preview" }, owner, next.revisionId);
  assert.deepEqual((await problems())[0].revisionId, next.revisionId);
  await owner.request(`revisions/${next.revisionId}/promote`, "POST", { version: 1 });
  assert.deepEqual(await problems(), []);
  await report({ message: "Only in preview" }, owner, next.revisionId);
  assert.equal((await problems())[0].count, 1);
  const marker = "Bearer " + "sample-only-".repeat(4);
  await report({ message: "Request failed with " + marker, file: "URL?token=" + marker }, owner, next.revisionId);
  assert.doesNotMatch(JSON.stringify((await pool.query("select * from milk.app_problems")).rows), /sample-only/);

  for (let i = 0; i < 25; i++) await report({ message: "Flood " + i }, owner, next.revisionId);
  await report({ message: "Only in preview" }, owner, next.revisionId);
  const flooded = await problems();
  assert.equal(flooded.length, 20);
  assert.equal(flooded.find((item: { message: string }) => item.message === "Only in preview").count, 2);

  await owner.request("revisions/" + live.revisionId + "/rollback", "POST", { version: 2 });
  assert.deepEqual(await problems(), []);
  await report({ message: "TypeError: x in app.js", file: "app.js", line: 7 });
  assert.equal((await problems())[0].count, 1);

  await owner.request("apps/journal", "DELETE", { confirm: "journal" });
  assert.equal((await pool.query("SELECT FROM milk.app_problems")).rowCount, 0);
});
