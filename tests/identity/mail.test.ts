import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { cookies, origin, portal } from "./portal.js";

const send = "/api/invites/email";
const email = "recipient@milk.example";

test("admin-only explicit invitation delivery, retry, revocation and replay", async t => {
  const log = t.mock.method(console, "error", () => {});
  const { request, bootstrap, listen, pool } = await portal(t);
  const outbound: Array<{ url: string; key: string | null; content: string; redirect?: string }> = [];
  let status = 503;
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    outbound.push({
      url: url.href, key: new Headers(init.headers).get("Idempotency-Key"),
      content: String(init.body), redirect: init.redirect,
    });
    return Response.json({ detail: "private-provider-diagnostic" }, { status });
  });
  const admin = await bootstrap();
  async function issue(input: object = { email }) {
    const response = await request("/api/invites", input, admin);
    assert.equal(response.status, 200);
    const { token } = await response.json();
    return { email, token };
  }
  const invitation = await issue();
  const disabled = await listen(true, false);
  assert.equal((await disabled(send, invitation, admin)).status, 503);
  assert.equal((await request(send, invitation)).status, 401);
  assert.equal((await request(send, invitation, admin, "https://foreign.example")).status, 403);
  assert.equal((await request(send, { ...invitation, organization: "default" }, admin)).status, 400);
  const memberEmail = "other@milk.example";
  const member = await request("/api/join", {
    ...await issue({ email: memberEmail }), email: memberEmail, name: "Other", password: "synthetic-password",
  });
  assert.equal(member.status, 200);
  assert.equal((await request(send, invitation, cookies(member))).status, 403);
  assert.equal(outbound.length, 0);
  const name = 'Atelier <img src=x> & "voisins"';
  await pool.query("UPDATE milk.organizations SET name=$1 WHERE id='default'", [name]);
  const expired = await issue({ email: "expired@milk.example" });
  await pool.query("UPDATE milk.invites SET expires_at=now() WHERE email='expired@milk.example'");
  const invalid = [
    { ...invitation, email: memberEmail }, await issue({}), { ...expired, email: "expired@milk.example" },
    { ...invitation, token: "z".repeat(43) },
  ];
  for (const data of invalid) assert.equal((await request(send, data, admin)).status, 404);
  await pool.query(`UPDATE milk.workspace_members SET is_admin=true
    WHERE user_id=(SELECT id FROM public."user" WHERE email=$1)`, [memberEmail]);
  assert.equal((await request(send, invitation, cookies(member))).status, 404);
  assert.equal((await request("/api/organizations", { name: "Other" }, admin)).status, 200);
  assert.equal((await request(send, invitation, admin)).status, 404);
  assert.equal((await request("/api/organizations/default/switch", {}, admin)).status, 200);
  assert.equal(outbound.length, 0);

  const failed = await request(send, invitation, admin);
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /private-provider-diagnostic/);
  // The operator learns what failed, without the recipient or the provider's text.
  assert.deepEqual(log.mock.calls.at(-1)?.arguments, ["E-mail not sent: HTTP or SMTP 503"]);
  assert.equal(outbound.length, 1);
  status = 200;
  const responses = await Promise.all([request(send, invitation, admin), request(send, invitation, admin)]);
  for (const res of responses) assert.deepEqual(await res.json(), { ok: true });
  assert.equal(outbound.length, 2);
  assert.deepEqual(outbound[0], outbound[1]);
  const sent = outbound[1];
  assert.equal(sent.url, "https://mail.example/emails");
  assert.equal(sent.redirect, "error");
  assert.ok(sent.key && !sent.key.includes(invitation.token));
  const message = JSON.parse(sent.content);
  assert.deepEqual(message.to, [email]);
  assert.ok(message.html.includes(origin + "/join#token=" + invitation.token));
  assert.match(message.html, /&lt;img src=x&gt; &amp; &quot;voisins&quot;/);
  assert.doesNotMatch(message.html, /<img/);
  assert.match(message.text, /usage unique/);
  assert.equal((await request("/api/join", {
    ...invitation, name: "Recipient", password: "synthetic-password",
  })).status, 200);
  assert.equal((await request(send, invitation, admin)).status, 404);
  assert.equal((await request(send, invitation, admin)).status, 404); // Tenth sender attempt.
  assert.equal((await request(send, invitation, admin)).status, 429);
  assert.equal(outbound.length, 2);
});

test("a stalled mail relay leaves the database pool to other requests", async t => {
  const { request, bootstrap, listen, pool } = await portal(t);
  const relay = new EventEmitter();
  let deliveries = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++deliveries <= 10) await once(relay, "resume");
    return Response.json({ ok: true });
  });
  const admin = await bootstrap();
  const issue = async (email: string) =>
    ({ email, token: (await (await request("/api/invites", { email }, admin)).json()).token as string });
  const invitations = await Promise.all(Array.from({ length: 10 }, (_, i) => issue(i + email)));
  const pending = invitations.map(invitation => request(send, invitation, admin));
  for (let i = 0; i < 80 && deliveries < 10; i++) await delay(25);
  assert.equal(deliveries, 10);
  const listed = async () => {
    const response = await Promise.race([request("/api/invites", undefined, admin), delay(3000, null)]);
    assert.equal(response?.status, 200);
    return (await response.json()).invites.map((invite: { sent: boolean }) => invite.sent);
  };
  try {
    assert.deepEqual(await listed(), Array(10).fill(false));
  } finally {
    relay.emit("resume");
    for (const response of await Promise.all(pending)) assert.equal(response.status, 200);
  }
  assert.deepEqual(await listed(), Array(10).fill(true));

  // A process that stops during delivery leaves a claim, never a sent mark.
  // Another process can retry once the claim expires.
  const restarted = await listen(true);
  await pool.query("UPDATE public.verification SET value='sending'");
  assert.deepEqual(await listed(), Array(10).fill(false));
  assert.equal((await restarted(send, invitations[0], admin)).status, 200);
  assert.equal(deliveries, 10);
  await pool.query(`UPDATE public.verification SET "expiresAt"=now()`);
  assert.equal((await restarted(send, invitations[0], admin)).status, 200);
  assert.equal(deliveries, 11);
  assert.equal((await listed()).filter(Boolean).length, 1);

  // A database failure after delivery is not reported as a mail failure.
  const log = t.mock.method(console, "error", () => {});
  await pool.query("ALTER TABLE public.verification ADD CONSTRAINT unsent CHECK (value <> 'sent') NOT VALID");
  assert.equal((await restarted(send, invitations[1], admin)).status, 503);
  assert.equal(deliveries, 12);
  assert.ok(log.mock.calls.every(call => !String(call.arguments[0]).startsWith("E-mail not sent")));
});
