import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { clientId, cookies, origin, owner, portal } from "./portal.js";

const start = "/api/auth/google";
const callback = "/api/auth/callback/google";
const email = "member@milk.example";

test("Google code exchange, account isolation and portal session", async t => {
  const { request, bootstrap, listen, pool } = await portal(t);
  const closed = await listen(false);
  const disabled = await listen(false, false);
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const other = await generateKeyPair("RS256");
  let exchanges = 0;
  let claims: JWTPayload = {};
  let challenge = "";
  let signingKey = privateKey;
  const exchangesSeen: string[] = [];

  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (String(url) === "https://www.googleapis.com/oauth2/v3/certs") {
      return Response.json({ keys: [{ ...await exportJWK(publicKey), kid: "test" }] });
    }
    exchanges++;
    const params = new URLSearchParams(String(init.body));
    exchangesSeen.push(JSON.stringify([
      String(url), init.method, init.redirect, params.get("client_id"), params.get("redirect_uri"),
      params.get("grant_type"), params.get("code"),
      createHash("sha256").update(params.get("code_verifier") ?? "").digest("base64url") === challenge,
    ]));
    const id_token = await new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "test" }).sign(signingKey);
    return Response.json({ id_token, access_token: "unused", refresh_token: "unused" });
  });

  async function begin(overrides: JWTPayload = {}, call = request, returnTo = "/apps/notes", invitation?: string) {
    const res = await call(start, { returnTo, invitation });
    assert.equal(res.status, 200);
    assert.match(res.headers.getSetCookie()[0], /HttpOnly/i);
    assert.match(res.headers.getSetCookie()[0], /Secure/i);
    assert.match(res.headers.getSetCookie()[0], /SameSite=Lax/i);
    const url = new URL((await res.json()).url);
    if (invitation) {
      assert.equal(url.href.includes(invitation), false);
      assert.equal((await pool.query("SELECT 1 FROM public.verification WHERE position($1 in value)>0",
        [invitation])).rowCount, 0);
    }
    assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    const q = url.searchParams;
    assert.equal(q.get("redirect_uri"), origin + callback);
    assert.equal(q.get("code_challenge_method"), "S256");
    assert.equal(q.has("client_secret"), false);
    challenge = q.get("code_challenge")!;
    const now = Math.floor(Date.now() / 1000);
    claims = {
      sub: "subject", email, name: "Member", email_verified: true, nonce: q.get("nonce"),
      iss: "https://accounts.google.com", aud: clientId, exp: now + 600, iat: now, ...overrides,
    };
    const path = callback + "?code=synthetic&state=" + q.get("state");
    const cookie = cookies(res);
    return (browser = cookie, suffix = "") => call(path + suffix, undefined, browser);
  }
  function denied(res: Response) {
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "/login?error=google");
    assert.doesNotMatch(cookies(res), /session_token/);
  }

  assert.equal((await disabled(start, {})).status, 503);
  assert.equal((await request(start, {}, "", "https://foreign.example")).status, 403);
  assert.equal((await request("/api/auth/milk-google", {})).status, 404);
  for (const returnTo of ["//evil.example", "/apps/../login", "/join#token=abc", "/apps/a%2fb", "/\\evil"]) {
    assert.equal((await request(start, { returnTo })).status, 400);
  }
  denied(await (await begin())()); // Bootstrap must happen separately.
  const ownerCookie = await bootstrap();
  denied(await (await begin({}, closed))());
  denied(await (await begin({ email: owner }))());
  for (const bad of [
    { email_verified: false }, { nonce: "wrong" }, { aud: "other" }, { iss: "other" },
    { exp: 1 }, { azp: "other" },
  ]) denied(await (await begin(bad))());
  signingKey = other.privateKey;
  denied(await (await begin())());
  signingKey = privateKey;
  assert.equal((await pool.query("SELECT 1 FROM public.account WHERE \"providerId\"='google'")).rowCount, 0);
  const expired = await begin();
  await pool.query("UPDATE public.verification SET \"expiresAt\" = now()");
  const before = exchanges;
  denied(await expired());
  const cancelled = await begin();
  denied(await cancelled(undefined, "&error=denied"));
  denied(await cancelled());
  assert.equal(exchanges, before);

  const finish = await begin();
  const count = exchanges;
  denied(await finish(""));
  const responses = await Promise.all([finish(), finish()]);
  assert.equal(exchanges, count + 1);
  const success = responses.find(res => res.headers.get("location") === "/apps/notes");
  assert.ok(success);
  denied(responses.find(res => res !== success)!);
  const cookie = cookies(success);
  assert.match(cookie, /session_token=/);
  const me = await (await request("/api/me", undefined, cookie)).json();
  assert.equal(me.user.email, email);
  assert.equal(me.isAdmin, true);
  const tokens = await pool.query(`SELECT "accessToken", "refreshToken", "idToken" FROM public.account
    WHERE "providerId" = 'google'`);
  assert.deepEqual(tokens.rows, [{ accessToken: null, refreshToken: null, idToken: null }]);
  const result = await pool.query("SELECT organization_id FROM milk.workspace_members WHERE user_id=$1", [me.user.id]);
  assert.equal(result.rowCount, 1);
  assert.notEqual(result.rows[0].organization_id, "default");
  const again = await (await begin({}, closed, "/join"))();
  assert.equal(again.headers.get("location"), "/join");
  assert.equal((await pool.query("SELECT 1 FROM milk.workspace_members")).rowCount, 2);
  const existing = await request("/api/invites", { email }, ownerCookie);
  assert.equal(existing.status, 200);
  const { token: existingToken } = await existing.json();
  const accepted = await request("/api/invites/accept", { token: existingToken }, cookies(again));
  assert.equal(accepted.status, 200);
  const list = await accepted.json();
  assert.equal(list.current, "default");
  assert.equal(list.organizations.length, 2);
  assert.equal((await (await request("/api/me", undefined, cookies(again))).json()).isAdmin, false);
  assert.equal((await (await request("/api/me", undefined, cookie)).json()).isAdmin, true);
  // A Workspace rename preserves grants even on a closed instance. A collision
  // must not change either account, and a new subject cannot inherit the email.
  const updated = "renamed@milk.example";
  const renamed = await (await begin({ email: updated.toUpperCase() }, closed))();
  assert.equal(renamed.headers.get("location"), "/apps/notes");
  const currentUser = async () => (await (await request("/api/me", undefined, cookies(renamed))).json()).user;
  assert.deepEqual(await currentUser(), { ...me.user, email: updated });
  denied(await (await begin({ email: owner }))());
  denied(await (await begin({ sub: "another", email: updated }))());
  assert.deepEqual(await currentUser(), { ...me.user, email: updated });
  assert.equal((await (await request("/api/me", undefined, ownerCookie)).json()).user.email, owner);
  const guest = { sub: "invited", email: "guest@milk.example" };
  const invite = await request("/api/invites", { email: guest.email }, ownerCookie);
  const { token } = await invite.json();
  assert.equal((await request(start, { returnTo: "/", invitation: token })).status, 400);
  denied(await (await begin({ sub: "mismatch", email: "wrong@milk.example" }, closed, "/join", token))());
  const welcomed = await (await begin(guest, closed, "/join", token))();
  assert.equal(welcomed.headers.get("location"), "/");
  const guestCookie = cookies(welcomed);
  const session = await (await request("/api/me", undefined, guestCookie)).json();
  assert.equal(session.user.email, guest.email);
  assert.equal(session.isAdmin, false);
  const membership = await (await request("/api/organizations", undefined, guestCookie)).json();
  assert.equal(membership.current, "default");
  assert.equal(membership.loginProvider, "google");
  assert.equal(membership.organizations.length, 1);
  assert.equal((await request("/api/invites/accept", { token }, guestCookie)).status, 403);
  const password = { currentPassword: "synthetic", newPassword: "synthetic-replacement" };
  assert.equal((await request("/api/password", password, guestCookie)).status, 400);
  await pool.query("UPDATE milk.workspace_members SET disabled=true WHERE user_id=$1", [me.user.id]);
  denied(await (await begin())());
  assert.equal((await pool.query('SELECT email FROM public."user" WHERE id=$1', [me.user.id])).rows[0].email, updated);
  assert.equal((await (await request("/api/me", undefined, cookie)).json()).user, null);
  // Another organization may still invite an account disabled everywhere.
  const design = await (await request("/api/organizations", { name: "Design" }, ownerCookie)).json();
  const rejoin = await (await request("/api/invites", { email: updated }, ownerCookie)).json();
  denied(await (await begin({ email: updated, sub: "another" }, closed, "/join", rejoin.token))());
  await pool.query(`UPDATE public."session" SET "expiresAt"=now() WHERE "userId"=$1`, [me.user.id]);
  const returned = await (await begin({ email: updated }, closed, "/join", rejoin.token))();
  assert.equal(returned.headers.get("location"), "/");
  const organizations = await (await request("/api/organizations", undefined, cookies(returned))).json();
  assert.deepEqual(organizations.organizations, [{ id: design.current, name: "Design", isAdmin: false }]);
  assert.equal((await pool.query(`SELECT 1 FROM public."session" WHERE "expiresAt"<=now()`)).rowCount, 0);
  for (const seen of exchangesSeen) assert.deepEqual(JSON.parse(seen), [
    "https://oauth2.googleapis.com/token", "POST", "error", clientId, origin + callback,
    "authorization_code", "synthetic", true,
  ]);
});

test("anonymous requests do not lock everyone out of Google sign-in or password recovery", async t => {
  const { request } = await portal(t);
  const statuses = async (path: string, input: () => object) => new Set((await Promise.all(
    Array.from({ length: 101 }, () => request(path, input())))).map(res => res.status));
  assert.deepEqual(await statuses(start, () => ({})), new Set([200]));
  let i = 0;
  assert.deepEqual(await statuses("/api/password/request", () => ({ email: `user${i++}@milk.example` })), new Set([200]));
  const token = () => randomBytes(32).toString("base64url");
  assert.deepEqual(await statuses("/api/password/reset", () => ({ token: token(), newPassword: token() })), new Set([400]));
});
