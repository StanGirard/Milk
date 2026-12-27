import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { cookies, origin, owner, portal } from "./portal.js";

const start = "/api/password/request";
const finish = "/api/password/reset";
const random = () => randomBytes(32).toString("base64url");

test("recovery hides account existence, binds the link once and revokes sessions and tokens across organizations", async t => {
  const { request, bootstrap, listen, pool } = await portal(t);
  const links: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    const { text, html, to } = JSON.parse(String(init.body));
    const link = text.split("\n\n")[1];
    if (url.href === "https://mail.example/emails" && to.length === 1 && to[0] === owner &&
        html.includes(link) && link.startsWith(origin + "/reset#token=")) links.push(link);
    return Response.json({ ok: true });
  });
  const session = await bootstrap();
  const disabled = await listen(false, false);
  assert.equal((await disabled(start, { email: owner })).status, 503);
  assert.equal((await request(start, { email: owner }, "", "https://foreign.example")).status, 403);
  assert.equal((await request(start, { email: "wrong" })).status, 400);
  const mint = async () => assert.equal((await request("/api/tokens", { name: "Build" }, session)).status, 200);
  await mint();
  await request("/api/organizations", { name: "Design" }, session);
  await mint();
  const ask = async (email: string) => {
    const response = await request(start, { email });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
  };
  async function sent(number: number) {
    for (let i = 0; i < 80 && links.length < number; i++) await delay(25);
    assert.equal(links.length, number);
    const token = new URLSearchParams(new URL(links[number - 1]).hash.slice(1)).get("token")!;
    assert.match(token, /^[\w-]{43}$/);
    return token;
  }
  await ask("unknown@milk.example");
  await ask(owner.toUpperCase());
  const first = await sent(1);
  await ask(owner);
  const newPassword = random();
  assert.equal((await request(finish, { token: first, newPassword: "bad" })).status, 400);
  assert.equal((await request(finish, { token: first, newPassword }, "", "https://foreign.example")).status, 403);
  const stored = await pool.query("SELECT * FROM public.verification WHERE identifier = 'milk-reset'");
  assert.equal(stored.rowCount, 1);
  assert.equal(JSON.stringify(stored.rows).includes(first), false);
  await pool.query(`UPDATE public.verification SET "expiresAt"=now(), "createdAt"=now()-interval '16 minutes'`);
  assert.equal((await request(finish, { token: first, newPassword })).status, 400);
  await ask(owner);
  const token = await sent(2);
  const apply = () => request(finish, { token, newPassword });
  const responses = await Promise.all([apply(), apply()]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 400]);
  for (const r of responses) assert.equal(cookies(r), "");
  assert.equal((await (await request("/api/me", undefined, session)).json()).user, null);
  const revoked = await pool.query("SELECT revoked_at FROM milk.cli_tokens");
  assert.equal(revoked.rowCount, 2);
  assert.ok(revoked.rows.every(row => row.revoked_at));
  assert.equal((await apply()).status, 400);

  const login = await request("/api/login", { email: owner, password: newPassword });
  assert.equal(login.status, 200);
  await ask(owner);
  const leftover = await sent(3);
  assert.equal((await request("/api/password", { currentPassword: newPassword, newPassword: random() },
    cookies(login))).status, 200);
  assert.equal((await request(finish, { token: leftover, newPassword })).status, 400);
  assert.equal((await pool.query("SELECT 1 FROM public.verification WHERE identifier = 'milk-reset'")).rowCount, 0);
});
