import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, project, random } from "./fixture.js";

const path = "apps/desk/";
const person = { name: "Léa", email: "lea@customer.example" };

test("single-use Resend guest links sign into one live app and revocation also invalidates existing frames", async t => {
  const messages: Array<{ to: string; text: string }> = [];
  const { app, owner, invite, pool } = await fixture(t, { resend: {
    async domains() { return { domains: [], restricted: true }; },
    async send(_key, _id, _from, mail) { messages.push(mail); },
  } });
  const origin = "https://milk.example";
  const request = (suffix: string, method = "GET", data?: object, cookie = "", guest = true) => app.request(origin + "/api/" + suffix, {
    method, headers: { origin, cookie, "content-type": "application/json", ...(guest && { "X-Milk-Guest": "1" }) },
    body: data ? JSON.stringify(data) : undefined,
  });
  const admin = owner.request;
  const input = project("desk");
  const manifest = { ...input.manifest, services: { ...input.manifest.services, email: true, storage: { visibility: "personal" } } };
  input.source["milk.yaml"] = Buffer.from(JSON.stringify(manifest)).toString("base64");
  input.source["schema.yaml"] = Buffer.from(JSON.stringify({ tables: {
    notes: { visibility: "team", columns: { body: "text" } },
    balances: { visibility: "report", columns: { minor: "number" } },
  } })).toString("base64");
  const { revisionId } = await admin("deploy", "POST", { ...input, manifest });
  const draft = await admin("deploy", "POST", { ...input, manifest, mode: "draft", version: 1 });
  await admin("deploy", "POST", project("other"));
  const editor = await invite("editor");
  await admin(path + "members/" + editor.id, "PUT", { role: "editor" });
  await editor.request(path + "guests", "GET", undefined, 403);
  await admin(path + "guests", "POST", person, 409);
  await admin(path + "email", "PUT", { key: "re_" + random(), from: "team@demo.example", recipients: "members" });
  await admin(path + "storage", "PUT", { provider: "milk" });
  await admin(path + "guests", "POST", person);
  await admin(path + "guests", "POST", person, 409);
  const management = await admin(path + "guests");
  assert.equal(management.ready, true);
  assert.equal(management.guests.length, 1);
  const id = management.guests[0].id;
  const link = async (email: string) => {
    const response = await request(path + "guest/request", "POST", { email });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
  };
  await link("nobody@customer.example");
  assert.equal(messages.length, 0);
  await link(person.email);
  await link(person.email);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, person.email);
  const ticket = messages[0].text.match(/https:\/\/milk.example\/acces\/desk#ticket=([\w-]{43})/)?.[1];
  assert.ok(ticket);
  const check = () => request(path + "guest/enter", "POST", { ticket });
  assert.equal((await request("apps/other/guest/enter", "POST", { ticket })).status, 401);
  const [a, b] = await Promise.all([check(), check()]);
  assert.deepEqual([a.status, b.status].sort(), [200, 401]);
  const header = (a.ok ? a : b).headers.get("set-cookie")!;
  assert.match(header, /HttpOnly/i);
  assert.match(header, /Secure/i);
  assert.match(header, /SameSite=Lax/i);
  const cookie = header.split(";")[0];
  const sessions = JSON.stringify((await pool.query("select * from milk.guest_sessions")).rows);
  assert.ok(!sessions.includes(cookie.split("=")[1]));
  assert.ok(!JSON.stringify((await pool.query("select * from milk.app_guests")).rows).includes(ticket));
  const read = async (suffix: string) => (await request(suffix, "GET", undefined, cookie)).json();
  const post = (suffix: string, data: object) => request(path + suffix, "POST", data, cookie);
  assert.deepEqual((await read(path + "guest")).session.user, { ...person, id });
  assert.equal((await read("apps/other/guest")).session, null);
  assert.equal((await read("me")).user, null);
  assert.equal((await request("apps", "GET", undefined, cookie)).status, 401);
  assert.equal((await request(path + "checkout", "GET", undefined, cookie)).status, 401);
  assert.equal((await request(path + "frame", "POST", { revisionId }, cookie, false)).status, 401);
  assert.equal((await post("frame", { revisionId: draft.revisionId })).status, 404);
  const frame = await (await post("frame", { revisionId })).json();
  assert.ok(frame.url);
  assert.equal((await app.request(frame.url)).status, 200);
  const runtime = (op: string, args: object) => ({ revisionId, request: { id: "guest", op, args } });
  const run = async (op: string, args: object) => (await post("runtime", runtime(op, args))).json();
  assert.deepEqual((await run("auth.user", {})).data, { id, ...person });
  assert.equal((await run("connections.call", { alias: "directory", tool: "lookup", input: {} })).error.code, "FORBIDDEN");
  assert.equal((await run("email.send", { to: person.email, subject: "Test", text: "Sample" })).error.code, "FORBIDDEN");
  for (const query of [
    { table: "balances", action: "select" },
    { table: "balances", action: "aggregate", metrics: { count: "count" } },
  ]) assert.equal((await run("db.query", query)).ok, false);
  assert.equal((await admin(path + "runtime", "POST", runtime("db.query", {
    table: "balances", action: "select",
  }))).ok, true);
  const insert = { table: "notes", action: "insert", values: { body: "Updated" } };
  assert.equal((await run("db.query", insert)).data[0].user_id, id);
  const count = { table: "notes", action: "aggregate", metrics: { count: "count" } };
  assert.deepEqual((await run("db.query", count)).data, [{ count: 1 }]);
  assert.equal((await run("storage.upload", { name: "guest.txt", type: "text/plain", base64: "YWJj" })).ok, true);
  assert.equal((await run("storage.list", {})).data.length, 1);
  assert.deepEqual((await admin(path + "runtime", "POST", runtime("storage.list", {}))).data, []);
  assert.ok((await admin(path + "guests")).guests[0].lastLogin);
  await admin(path + "guests/" + id, "DELETE");
  assert.equal((await read(path + "guest")).session, null);
  assert.equal((await post("runtime", runtime("auth.user", {}))).status, 401);
  assert.equal((await app.request(frame.url)).status, 404);
  assert.equal((await check()).status, 401);

  // Disabling the service must invalidate outstanding links across reactivation.
  await admin(path + "guests", "POST", person);
  await link(person.email);
  const pending = messages[1].text.match(/ticket=([\w-]{43})/)![1];
  await admin(path + "services", "PATCH", { service: "email", enabled: false });
  await admin(path + "services", "PATCH", { service: "email", enabled: true });
  assert.equal((await request(path + "guest/enter", "POST", { ticket: pending })).status, 401);
  // Removing the project from a team sender invalidates an active session,
  // even if the owner later connects the exact same profile.
  await admin("senders", "POST", { key: "re_" + random(), from: "shared@demo.example", recipients: "any" });
  const { senderId } = (await admin("senders")).senders[0];
  await admin(path + "email", "PUT", { senderId });
  const fresh = { name: "Sam", email: "sam@customer.example" };
  await admin(path + "guests", "POST", fresh);
  await link(fresh.email);
  const guestTicket = messages.at(-1)!.text.match(/ticket=([\w-]{43})/)![1];
  const entered = await request(path + "guest/enter", "POST", { ticket: guestTicket });
  assert.equal(entered.status, 200);
  const guestCookie = entered.headers.get("set-cookie")!.split(";")[0];
  const session = async () => (await (await request(path + "guest", "GET", undefined, guestCookie)).json()).session;
  assert.equal((await session()).user.name, fresh.name);
  const access = async (allowed: [] | null) => {
    const { revision } = (await admin("senders?manage=1")).senders[0].access;
    await admin("senders/" + senderId + "/access", "PUT", { revision, allowed });
  };
  await access([]);
  assert.equal(await session(), null);
  await access(null);
  await admin(path + "email", "PUT", { senderId });
  assert.equal((await admin(path + "guests")).ready, true);
  assert.equal(await session(), null);
  await admin(path + "transfer", "POST", { userId: editor.id });
  assert.deepEqual((await editor.request(path + "guests")).guests, []);
});
