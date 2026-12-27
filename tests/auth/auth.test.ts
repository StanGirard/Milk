import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { createAuth, type AuthOptions } from "../../apps/server/src/auth/index.js";
import { MetadataStore, migrate } from "../../apps/server/src/base/index.js";
import { ApiErrorSchema, routes, type Operation, type Output } from "../../packages/core/src/index.js";
import { cluster } from "./cluster.js";

const random = () => randomBytes(32).toString("hex");
const publicOrigin = "https://milk.example";
const owner = { name: "Owner", email: "owner@milk.local", password: random() };
const colleague = { name: "Colleague", email: "team@milk.local", password: random() };

type RequestOptions = {
  cookie?: string;
  bearer?: string;
  input?: object;
  origin?: string;
  id?: string;
};

async function listen(t: TestContext, options: AuthOptions) {
  const app = new Hono();
  const auth = createAuth(options);
  const { requireActor, roleFor } = auth;
  app.post("/role", async c => c.json(await roleFor("notes", (await requireActor(c)).id)));
  auth.register(app);
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port;

  function request(path: string, method: string, { cookie, bearer, input, origin, id }: RequestOptions) {
    const headers = new Headers();
    if (cookie) headers.set("cookie", cookie);
    if (bearer) headers.set("authorization", "Bearer " + bearer);
    if (origin !== "" && (!bearer || origin !== undefined)) headers.set("origin", origin ?? options.publicOrigin);
    if (input) headers.set("content-type", "application/json");
    return fetch(url + path.replace(":slug", "notes").replace(/:(user|token)Id/, id ?? "absent"), {
      method, headers, body: JSON.stringify(input),
    });
  }

  async function call<K extends Operation>(op: K, opts: RequestOptions = {}, status = 200) {
    const route = routes[op];
    const res = await request(route.path, route.method, opts);
    assert.equal(res.status, status, op + " returned " + res.status);
    const json: unknown = await res.json();
    const cookies = res.headers.getSetCookie();
    if (status !== 200) {
      ApiErrorSchema.parse(json);
      assert.equal(cookies.length, 0);
    } else {
      route.output.parse(json);
      assert.equal(res.headers.get("cache-control"), "no-store");
    }
    const cookie = cookies.map(value => value.split(";")[0]).join("; ");
    return { data: json as Output<K>, cookie, cookies };
  }

  return { call, request, roleFor };
}

test("workspace identity over HTTP and PostgreSQL", async t => {
  const pool = cluster(t);
  await migrate(pool);
  const secret = random();
  const token = random();
  const options = { pool, publicOrigin, secret };
  const first = await listen(t, { ...options, bootstrapToken: token });
  const second = await listen(t, { ...options, bootstrapToken: token });
  const input = { ...owner, token };
  const login = { email: owner.email, password: owner.password };
  const { call, request, roleFor } = await listen(t, options);

  await t.test("closed by default, canonical origin, no raw signup or duplicate inventory", async () => {
    assert.deepEqual((await call("me")).data, { user: null, isAdmin: false });
    await call("join", { input }, 401);
    await first.call("join", { input, origin: "" }, 403);
    await first.call("join", { input, origin: "https://elsewhere.example" }, 403);
    await first.call("join", { input: { ...input, token: random() } }, 401);
    await first.call("join", { input: { ...input, isAdmin: true } }, 400);
    await call("login", { input: login, origin: "null" }, 403);
    assert.equal((await request("/api/auth/sign-up/email", "POST", { input })).status, 404);
    assert.equal((await request("/api/admin/apps", "GET", {})).status, 404);
    await call("members", {}, 401);
  });

  const race = await Promise.all([first, second].map(server =>
    server.request("/api/join", "POST", { input })));
  assert.deepEqual(race.map(r => r.status).sort(), [200, 401]);
  const success = race.find(r => r.ok)!;
  const joined = routes.join.output.parse(await success.json());
  const adminId = joined.user!.id;
  const session = success.headers.getSetCookie()[0];
  const admin = { cookie: session.split(";")[0] };

  await t.test("single bootstrap, HTTPS session survives restart without bootstrap configuration", async () => {
    assert.ok(joined.isAdmin);
    assert.ok(/; HttpOnly/i.test(session) && /; Secure/i.test(session) && /; SameSite=Lax/i.test(session));
    assert.deepEqual((await call("me", admin)).data, joined);
    await second.call("join", { input: { ...colleague, token } }, 401);
    const rotated = random();
    const restarted = await listen(t, { ...options, bootstrapToken: rotated });
    await restarted.call("join", { input: { ...colleague, token: rotated } }, 401);
    await call("setMember", { ...admin, id: adminId, input: { disabled: true } }, 409);
    await call("setMember", { ...admin, id: adminId, input: { isAdmin: false } }, 409);
    const passwords = await pool.query('SELECT password FROM public."account"');
    assert.equal(passwords.rowCount, 1);
    assert.ok(passwords.rows[0].password && passwords.rows[0].password !== owner.password);
  });

  await t.test("real local-domain login, logout, generic denial and session expiry", async () => {
    const bad = await call("login", { input: { ...login, password: random() } }, 401);
    const unknown = await call("login", { input: { ...login, email: colleague.email } }, 401);
    assert.deepEqual(bad.data, unknown.data);
    const local = await listen(t, { ...options, publicOrigin: "http://localhost:3000" });
    const { cookie, cookies, data } = await local.call("login", { input: login });
    assert.deepEqual(data, joined);
    assert.ok(!/; Secure/i.test(cookies[0]));
    await local.call("logout", { cookie, origin: "" }, 403);
    assert.deepEqual((await local.call("me", { cookie })).data, joined);
    assert.ok((await local.call("logout", { cookie })).cookies.length);
    assert.equal((await local.call("me", { cookie })).data.user, null);
    const other = await call("login", { input: login });
    const expire = () => pool.query(`UPDATE public."session" SET "expiresAt" = now() - interval '1 day'
      WHERE id = (SELECT id FROM public."session" ORDER BY "createdAt" DESC LIMIT 1)`);
    await expire();
    await call("members", { cookie: other.cookie }, 401);
    // Browsers drop expired cookies, so nothing else ever deletes these rows.
    await call("login", { input: login });
    await expire();
    await call("login", { input: login });
    assert.equal((await pool.query(`SELECT 1 FROM public."session" WHERE "expiresAt" <= now()`)).rowCount, 0);
  });

  await t.test("email binding, expired invites and rollback of duplicate account claim", async () => {
    await call("invite", { ...admin, origin: "null" }, 403);
    await call("setMember", { ...admin, id: "%00", input: { isAdmin: true } }, 400);
    const expired = (await call("invite", admin)).data;
    await pool.query("UPDATE milk.invites SET expires_at = now() - interval '1 minute'");
    await call("join", { input: { ...colleague, token: expired.token } }, 401);
    const bound = (await call("invite", { ...admin, input: { email: colleague.email } })).data;
    await call("join", { input: { ...owner, email: "different@milk.local", token: bound.token } }, 401);
    const open = (await call("invite", admin)).data;
    await call("join", { input: { ...owner, token: open.token } }, 401);
    const claims = await Promise.all(["one", "two"].map(name => request("/api/join", "POST", {
      input: { ...colleague, email: name + "@milk.local", token: open.token },
    })));
    assert.deepEqual(claims.map(r => r.status).sort(), [200, 401]);
    const invites = await pool.query("SELECT token_hash FROM milk.invites");
    assert.ok(invites.rows.every(row => /^[a-f0-9]{64}$/.test(row.token_hash)));
    await call("join", { input: { ...colleague, token: open.token } }, 401);
  });

  const invite = (await call("invite", { ...admin, input: { email: colleague.email.toUpperCase() } })).data;
  const member = await call("join", { input: { ...colleague, token: invite.token } });
  const id = member.data.user!.id;
  const user = { cookie: member.cookie };
  const mint = { input: { name: "Laptop" } };
  const cli = (await call("mintToken", { ...user, ...mint })).data;
  const bearer = cli.token;

  await t.test("CLI isolation, one-time disclosure, revocation and expiry", async () => {
    assert.equal(member.data.isAdmin, false);
    assert.deepEqual((await call("me", { bearer })).data, member.data);
    await call("tokens", { bearer }, 403);
    await call("mintToken", { bearer, ...mint }, 403);
    await call("revokeToken", { bearer, id: cli.id }, 403);
    await call("me", { ...admin, bearer }, 403);
    await call("me", { bearer: random() }, 401);
    await call("revokeToken", { ...admin, id: cli.id }, 404);
    assert.deepEqual((await call("tokens", admin)).data.tokens, []);
    const listed = (await call("tokens", user)).data.tokens;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, cli.id);
    const stored = await pool.query("SELECT token_hash FROM milk.cli_tokens");
    assert.ok(/^[a-f0-9]{64}$/.test(stored.rows[0].token_hash));
    const revoked = (await call("mintToken", { ...user, ...mint })).data;
    await call("revokeToken", { ...user, id: revoked.id });
    await call("me", { bearer: revoked.token }, 401);
    const expired = (await call("mintToken", { ...user, ...mint })).data;
    await pool.query("UPDATE milk.cli_tokens SET expires_at = now() WHERE id = $1", [expired.id]);
    await call("me", { bearer: expired.token }, 401);
    assert.equal((await call("tokens", user)).data.tokens.length, 1);
  });

  await call("invite", user, 403);
  await call("setMember", { ...user, id, input: { isAdmin: true } }, 403);
  await call("members", user, 403);
  await new MetadataStore(pool).transaction(async client => {
    await client.query(`INSERT INTO milk.apps(id, slug, name, owner_id, revision_id)
      VALUES ('app', 'notes', 'Notes', $1, 'one')`, [id]);
    await client.query(`INSERT INTO milk.revisions
      (id, app_id, author_id, base_version, manifest, source, assets)
      VALUES ('one', 'app', $1, 0, '{}', '{}', '{}')`, [id]);
    await client.query("INSERT INTO milk.activations VALUES ('app', 1, 'one', $1)", [id]);
  });

  await t.test("injected actor, fixed owner and immediate grants independent of admin", async () => {
    assert.equal(await roleFor("notes", adminId), null);
    assert.equal(await roleFor("notes", id), "owner");
    const grant = { id: adminId, input: { role: "viewer" } };
    await call("grant", { ...admin, ...grant, id }, 403);
    await call("grant", { ...user, ...grant, id }, 403);
    await call("remove", { ...user, id }, 403);
    await call("grant", { ...user, ...grant, id: "missing" }, 404);
    await call("grant", { ...user, ...grant, input: { role: "owner" } }, 400);
    await call("grant", { ...user, ...grant, origin: "" }, 403);
    await call("grant", { bearer, ...grant, origin: "https://elsewhere.example" }, 403);
    await call("grant", { bearer, ...grant });
    assert.equal(await (await request("/role", "POST", admin)).json(), "viewer");
    await call("grant", { ...user, id: adminId, input: { role: "editor" } });
    assert.equal(await roleFor("notes", adminId), "editor");
    await call("remove", { bearer, id: adminId });
    assert.equal(await roleFor("notes", adminId), null);
    assert.equal((await pool.query("SELECT 1 FROM milk.audit")).rowCount, 3);
    const others = (await call("members", user)).data.members;
    const third = others.find(m => m.id !== adminId && m.id !== id)!.id;
    await call("setMember", { ...admin, id: third, input: { disabled: true } });
    await call("grant", { ...user, ...grant, id: third }, 404);
    assert.equal((await call("members", user)).data.members.length, 2);
    assert.equal((await call("members", admin)).data.members.length, 3);
  });

  await t.test("disabled account loses sessions, bearer and role, including after re-enable for old credentials", async () => {
    await call("setMember", { ...admin, id, input: { disabled: true } });
    await call("members", user, 401);
    await call("me", { bearer }, 401);
    assert.equal(await roleFor("notes", id), null);
    const input = { email: colleague.email, password: colleague.password };
    await call("login", { input }, 401);
    await call("setMember", { ...admin, id, input: { disabled: false } });
    await call("members", user, 401);
    await call("me", { bearer }, 401);
    const restored = await call("login", { input });
    await call("setMember", { ...admin, id, input: { isAdmin: true } });
    assert.ok((await call("me", { cookie: restored.cookie })).data.isAdmin);
    const demotions = await Promise.all([{ ...admin, id: adminId }, { cookie: restored.cookie, id }]
      .map(opts => request("/api/members/:userId", "PATCH", { ...opts, input: { isAdmin: false } })));
    assert.deepEqual(demotions.map(r => r.status).sort(), [200, 409]);
  });

  await t.test("separate login and invitation claim limits", async () => {
    const login = { email: "limit@milk.local", password: random() };
    const join = { ...login, name: "Test", token: random() };
    for (let i = 0; i < 10; i++) {
      await call("login", { input: login }, 401);
      await call("join", { input: join }, 401);
    }
    await call("login", { input: login }, 429);
    await call("join", { input: join }, 429);
  });

  await t.test("an outsider cannot use up the attempts of a browser that signed in before", async () => {
    const server = await listen(t, options);
    const { cookie, cookies } = await server.call("login", { input: login });
    assert.match(cookies[0], /session_token=/);
    assert.match(cookies[1], /^milk-known=\S+; .*Path=\/api\/login; HttpOnly; Secure; SameSite=Strict$/);
    const wrong = { ...login, password: random() };
    for (let i = 0; i < 9; i++) await server.call("login", { input: wrong }, 401);
    await server.call("login", { input: login }, 429);
    await server.call("login", { input: login, cookie: cookie.replace(/.$/, "") }, 429);
    await server.call("login", { input: login, cookie });
    // That browser proves one account only, and its attempts are bounded too.
    const guess = { ...wrong, email: "other@milk.local" };
    for (let i = 0; i < 10; i++) await server.call("login", { input: guess, cookie }, 401);
    await server.call("login", { input: guess, cookie }, 429);
    for (let i = 0; i < 9; i++) await server.call("login", { input: wrong, cookie }, 401);
    await server.call("login", { input: login, cookie }, 429);
  });
});

test("member password rotation over registered routes", async t => {
  const pool = cluster(t);
  await migrate(pool);
  const bootstrapToken = random();
  const { call, request } = await listen(t, { pool, publicOrigin, secret: random(), bootstrapToken });
  const admin = await call("join", { input: { ...owner, token: bootstrapToken } });
  const invite = await call("invite", { cookie: admin.cookie });
  const member = await call("join", { input: { ...colleague, token: invite.data.token } });
  const { cookie } = member;
  const login = { email: colleague.email, password: colleague.password };
  const other = await call("login", { input: login });
  const mint = async (cookie: string) => (await call("mintToken", { cookie, input: { name: "Test" } })).data.token;
  const bearer = await mint(cookie);
  const second = await mint(other.cookie);
  const independent = await mint(admin.cookie);
  const input = { currentPassword: login.password, newPassword: random() };

  await t.test("only a same-origin active session can submit the strict password pair", async () => {
    await call("changePassword", { input }, 401);
    await call("changePassword", { cookie, input, origin: "" }, 403);
    await call("changePassword", { cookie, input, origin: "https://elsewhere.example" }, 403);
    await call("changePassword", { bearer, input, origin: publicOrigin }, 403);
    await call("changePassword", { bearer, cookie, input }, 403);
    await call("changePassword", { cookie, input: { ...input, userId: admin.data.user!.id } }, 400);
    await call("changePassword", { cookie, input: { ...input, newPassword: "" } }, 400);
    await call("changePassword", { cookie, input: { newPassword: random() } }, 400);
    assert.equal((await request("/api/auth/change-password", "POST", { cookie, input })).status, 404);
  });

  await t.test("incorrect password is retryable and returns no credentials", async () => {
    const failure = await call("changePassword", { cookie, input: { ...input, currentPassword: random() } }, 400);
    assert.deepEqual(failure.data, { error: { code: "invalid_current_password", message: "Incorrect current password" } });
    assert.deepEqual((await call("me", { cookie })).data, member.data);
    assert.deepEqual((await call("me", { bearer })).data, member.data);
  });

  await t.test("failed CLI revocation rolls back the password and both sessions", async () => {
    await pool.query("ALTER TABLE milk.cli_tokens ADD CONSTRAINT keep_active CHECK (revoked_at IS NULL)");
    try {
      await call("changePassword", { cookie, input }, 503);
    } finally {
      await pool.query("ALTER TABLE milk.cli_tokens DROP CONSTRAINT keep_active");
    }
    assert.deepEqual((await call("me", { cookie })).data, member.data);
    assert.deepEqual((await call("me", { cookie: other.cookie })).data, member.data);
    assert.deepEqual((await call("me", { bearer: second })).data, member.data);
    await call("login", { input: { ...login, password: input.newPassword } }, 401);
  });

  const rotated = await call("changePassword", { cookie, input });
  await t.test("only the replacement cookie survives and unrelated credentials are untouched", async () => {
    assert.ok(rotated.cookie && rotated.cookie !== cookie);
    assert.deepEqual((await call("me", { cookie: rotated.cookie })).data, member.data);
    assert.deepEqual((await call("tokens", { cookie: rotated.cookie })).data.tokens, []);
    for (const stale of [cookie, other.cookie]) {
      await call("changePassword", { cookie: stale, input }, 401);
      await call("mintToken", { cookie: stale, input: { name: "Test" } }, 401);
    }
    await call("me", { bearer }, 401);
    await call("me", { bearer: second }, 401);
    assert.deepEqual((await call("me", { cookie: admin.cookie })).data, admin.data);
    assert.deepEqual((await call("me", { bearer: independent })).data, admin.data);
    await call("login", { input: login }, 401);
    await call("login", { input: { ...login, password: input.newPassword } });
    assert.equal((await pool.query("SELECT 1 FROM milk.audit")).rowCount, 0);
  });

  await t.test("disabled members cannot change their credentials", async () => {
    await call("setMember", { cookie: admin.cookie, id: member.data.user!.id, input: { disabled: true } });
    await call("changePassword", { cookie: rotated.cookie,
      input: { currentPassword: input.newPassword, newPassword: random() } }, 401);
  });
});

test("concurrent changes serialize across servers and password attempts are bounded", async t => {
  const pool = cluster(t);
  await migrate(pool);
  const options = { pool, publicOrigin, secret: random(), bootstrapToken: random() };
  const first = await listen(t, options);
  const second = await listen(t, options);
  const { cookie } = await first.call("join", { input: { ...owner, token: options.bootstrapToken } });
  const other = await second.call("login", { input: { email: owner.email, password: owner.password } });
  const changes = [cookie, other.cookie].map(cookie => ({
    cookie, input: { currentPassword: owner.password, newPassword: random() },
  }));
  const results = await Promise.all([first, second].map((server, index) =>
    server.request("/api/password", "POST", changes[index])));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 401]);
  const winner = changes[results.findIndex(result => result.ok)];
  const login = { email: owner.email, password: winner.input.newPassword };
  const fresh = await first.call("login", { input: login });

  const restarted = await listen(t, options);
  const attempt = { cookie: fresh.cookie, input: { currentPassword: random(), newPassword: random() } };
  for (let i = 0; i < 10; i++) await restarted.call("changePassword", attempt, 400);
  await restarted.call("changePassword", attempt, 429);
  await restarted.call("login", { input: login });
});
