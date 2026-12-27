import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { Hono } from "hono";
import { registerAuth } from "../../apps/server/src/auth/index.js";
import { migrate } from "../../apps/server/src/base/index.js";
import { registerPublisher } from "../../apps/server/src/publisher/index.js";
import { ApiErrorSchema, MeSchema } from "../../packages/core/src/index.js";
import { cluster } from "./cluster.js";

const random = () => randomBytes(32).toString("hex");
const publicOrigin = "https://milk.example";

function setting(t: TestContext, key: string, value?: string) {
  const previous = process.env[key];
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

test("v1 upgrade preserves records, legacy inserts and organization-specific keys on repeat", async t => {
  const pool = cluster(t);
  setting(t, "MILK_ORGANIZATION_NAME", "The Vibe Company");
  await pool.query(await readFile("apps/server/migrations/001_metadata.sql", "utf8"));
  await pool.query(`
    INSERT INTO public."user"(id,name,email) VALUES ('u','Alice','alice@example.org');
    INSERT INTO public."session"(id,"userId",token,"expiresAt") VALUES ('s','u','example',now()+interval '1 day');
    INSERT INTO milk.workspace_members VALUES ('u',true);
    INSERT INTO milk.invites(token_hash,expires_at) VALUES ('invite',now());
    INSERT INTO milk.cli_tokens(user_id,name,token_hash,expires_at) VALUES ('u','test','hash',now());
    INSERT INTO milk.connectors VALUES ('recipe','Test','https://example.org','[]','u');
    INSERT INTO milk.user_connections VALUES ('u','recipe','sealed');
    INSERT INTO milk.apps(id,slug,name,owner_id,revision_id) VALUES ('a','notes','Notes','u','r');
    INSERT INTO milk.revisions(id,app_id,author_id,base_version,manifest,source,assets)
      VALUES ('r','a','u',0,'{}','{}','{}');
    INSERT INTO milk.activations VALUES ('a',1,'r','u');
  `);
  await migrate(pool);
  assert.deepEqual((await pool.query("SELECT id,name FROM milk.organizations")).rows,
    [{ id: "default", name: "The Vibe Company" }]);
  await pool.query(`
    UPDATE milk.organizations SET name='Updated';
    INSERT INTO milk.organizations VALUES ('b','Second');
    INSERT INTO milk.workspace_members(user_id,organization_id) VALUES ('u','b');
    INSERT INTO milk.connectors VALUES ('recipe','Second','https://example.org','[]','u',now(),'b');
    INSERT INTO milk.user_connections VALUES ('u','recipe','other',now(),'b');
    INSERT INTO milk.user_connections VALUES ('u','legacy','another');
    INSERT INTO milk.app_domains(host,app_id,challenge) VALUES ('app.example.org','a','proof');
  `);
  setting(t, "MILK_ORGANIZATION_NAME", "x".repeat(130));
  await migrate(pool);
  for (const table of ["workspace_members","invites","cli_tokens","apps","connectors","user_connections"]) {
    const rows = await pool.query(`SELECT 1 FROM milk.${table} WHERE organization_id='default'`);
    assert.equal(rows.rowCount, table === "user_connections" ? 2 : 1, table);
  }
  assert.deepEqual((await pool.query(`
    SELECT o.name, a.organization_access, c.ciphertext, s.organization_id
    FROM milk.apps a JOIN milk.organizations o ON a.organization_id=o.id
    JOIN milk.user_connections c ON c.organization_id=o.id AND c.connector='recipe'
    JOIN public."session" s ON s."userId"=a.owner_id JOIN milk.app_domains d ON d.app_id=a.id`)).rows,
  [{ name: "Updated", organization_access: false, ciphertext: "sealed", organization_id: null }]);
});

type Headers = Record<string, string>;

async function setup(t: TestContext) {
  const pool = cluster(t);
  await migrate(pool);
  const app = new Hono();
  const bootstrapToken = random();
  const auth = registerAuth(app, { pool, publicOrigin, secret: random(), bootstrapToken });
  registerPublisher(app, {
    pool, publicOrigin, requireActor: auth.requireActor, requireAdmin: auth.requireAdmin,
    provisionDatabase: async () => assert.fail("No database requested"),
  });
  app.get("/role", async c => {
    const actor = await auth.requireActor(c);
    return c.json(await auth.roleFor("notes", actor.id, c.get("milkOrganizationId")));
  });
  app.get("/admin", async c => {
    await auth.requireAdmin(c);
    return c.json(c.get("milkOrganizationId"));
  });

  async function call(path: string, headers: Headers = {}, input?: object, status = 200,
    method = input ? "POST" : "GET") {
    const response = await app.request(path, {
      method, headers: { origin: publicOrigin, "content-type": "application/json", ...headers },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, status, method + " " + path);
    const data = await response.json();
    if (!response.ok) ApiErrorSchema.parse(data);
    const cookie = response.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
    return { data, session: { cookie } };
  }
  const owner = { name: "Alice", email: "alice@example.org", password: random() };
  const bootstrap = () => call("/api/join", {}, { ...owner, token: bootstrapToken });
  return { pool, call, bootstrap, owner, auth };
}

test("signup requires opt-in and bootstrap, validates, limits and rolls back failed session issuance", async t => {
  setting(t, "MILK_SIGNUP_ENABLED");
  const { pool, call, bootstrap } = await setup(t);
  const input = { name: "Zoé", email: "zoe@example.org", password: random(), organization: "Studio" };
  const register = (status: number, changes = {}) => call("/api/register", {}, { ...input, ...changes }, status);
  await register(403);
  process.env.MILK_SIGNUP_ENABLED = "true";
  await register(403);
  await bootstrap();
  process.env.MILK_SIGNUP_ENABLED = "TRUE";
  await register(403);
  process.env.MILK_SIGNUP_ENABLED = "true";
  for (const invalid of [{ name: " " }, { name: "·" }, { name: "https://example.org" }, { email: "bad" }, { organization: "  " },
    { organizationId: "default" }, { password: "short" }]) await register(400, invalid);
  await pool.query('ALTER TABLE public."session" ADD CONSTRAINT reject_new CHECK (false) NOT VALID');
  await register(503);
  await pool.query('ALTER TABLE public."session" DROP CONSTRAINT reject_new');
  assert.equal((await pool.query("SELECT 1 FROM milk.organizations")).rowCount, 1);
  const { data, session } = await register(200);
  assert.ok(MeSchema.parse(data).isAdmin);
  assert.deepEqual((await call("/api/me", session)).data, data);
  const orgs = (await call("/api/organizations", session)).data;
  assert.notEqual(orgs.current, "default");
  assert.deepEqual(orgs.organizations, [{ id: orgs.current, name: "Studio", isAdmin: true }]);
  for (let i = 0; i < 7; i++) await register(401);
  await register(429);
  assert.equal((await pool.query("SELECT 1 FROM milk.organizations")).rowCount, 2);
});

test("session switches isolate roles, invitations, administration and deployment credentials", async t => {
  const { pool, call, bootstrap, owner, auth } = await setup(t);
  const { session: alice, data } = await bootstrap();
  const id = data.user.id;
  const orgs = "/api/organizations";
  const legacy = "Previously accepted\n" + "x".repeat(130);
  await pool.query("UPDATE milk.organizations SET name=$1 WHERE id='default'", [legacy]);
  await migrate(pool);
  assert.equal((await call(orgs, alice)).data.organizations[0].name, "Mon organisation");
  assert.equal((await call("/api/context", alice)).data.organization.name, "Mon organisation");
  assert.equal((await pool.query("SELECT name FROM milk.organizations WHERE id='default'")).rows[0].name, legacy);
  await call(orgs + "/default", alice, { name: "Team" }, 200, "PATCH");
  const current = async (session: Headers) => (await call(orgs, session)).data.current;
  const mint = async (session: Headers) => (await call("/api/tokens", session, { name: "Build" })).data;
  const bearer = (token: string) => ({ authorization: "Bearer " + token });
  const invite = async (session: Headers, email: string) => (await call("/api/invites", session, { email })).data.token;
  const login = async () => (await call("/api/login", {}, { email: owner.email, password: owner.password })).session;
  const other = await login();
  const cli = await mint(alice);
  const created = (await call(orgs, alice, { name: "Design" })).data;
  const design = created.current;
  assert.notEqual(design, "default");
  assert.equal(created.organizations.length, 2);
  await pool.query(`UPDATE public."session" SET organization_id=NULL WHERE organization_id='default'`);
  assert.equal(await current(other), "default");
  assert.equal((await call("/admin", bearer(cli.token))).data, "default");
  assert.equal((await call("/admin", alice)).data, design);
  await call(orgs, bearer(cli.token), undefined, 403);
  await call(orgs + "/default", alice, { name: "Wrong" }, 404, "PATCH");
  await call(orgs + "/" + design, alice, { name: "Studio" }, 200, "PATCH");
  await call(orgs + "/default/switch", alice, { id: design }, 400);
  await call("/api/members/" + id, alice, { isAdmin: false }, 409, "PATCH");
  const stale = { ...alice, "X-Milk-Organization": "default" };
  await call("/api/members", stale, undefined, 403);
  await call("/api/invites", stale, {}, 403);
  await call("/api/tokens", stale, { name: "Denied" }, 403);
  await call("/api/tokens/" + cli.id, alice, undefined, 404, "DELETE");
  assert.deepEqual((await call("/api/tokens", alice)).data.tokens, []);
  const second = await mint(alice);
  const manifest = { app: "notes", frontend: "web" };
  await call("/api/deploy", bearer(cli.token), {
    manifest, source: { "milk.yaml": Buffer.from(JSON.stringify(manifest)).toString("base64") },
    assets: { "index.html": "YQ==" },
  });
  assert.equal((await call("/role", alice)).data, null);
  assert.equal(await auth.roleFor("notes", id), null);
  assert.equal((await call("/role", bearer(cli.token))).data, "owner");
  assert.equal((await call("/role", bearer(second.token))).data, null);

  const email = "bob@example.org";
  const pending = "/api/invites";
  const firstLink = await invite(alice, email);
  const invitations = (await call(pending, alice)).data.invites;
  assert.equal(invitations.length, 1);
  assert.equal(invitations[0].email, email);
  assert.equal(invitations[0].sent, false);
  assert.equal(JSON.stringify(invitations).includes(firstLink), false);
  assert.deepEqual((await call(pending, other)).data.invites, []);
  const revoke = pending + "/" + invitations[0].id;
  await call(revoke, other, {}, 404, "DELETE");
  await call(revoke, alice, {}, 200, "DELETE");
  await call(revoke, alice, {}, 404, "DELETE");
  await call("/api/join", {}, { token: firstLink, name: "Bob", email, password: random() }, 401);
  const token = await invite(alice, email);
  const password = random();
  const bob = await call("/api/join", {}, { token, name: "Bob", email, password });
  const bobId = bob.data.user.id;
  assert.deepEqual((await call(pending, alice)).data.invites, []);
  await call(pending, bob.session, undefined, 403);
  await call(revoke, bob.session, {}, 403, "DELETE");
  assert.equal(await current(bob.session), design);
  await call(orgs + "/default/switch", bob.session, {}, 404);
  await call(orgs + "/" + design, bob.session, { name: "Wrong" }, 403, "PATCH");
  await call("/api/members/" + bobId, other, { disabled: true }, 404, "PATCH");
  const grant = "/api/apps/notes/members/" + bobId;
  await call(grant, alice, { role: "editor" }, 404, "PUT");
  await call(grant, other, { role: "editor" }, 404, "PUT");
  await pool.query("UPDATE milk.apps SET organization_access=true WHERE slug='notes'");
  assert.equal((await call("/role", bob.session)).data, null);
  const accept = "/api/invites/accept";
  const bound = { token: await invite(other, email.toUpperCase()) };
  await call(accept, {}, bound, 401);
  await call(accept, alice, bound, 403);
  assert.equal(await current(alice), design);
  await call(accept, bob.session, bound);
  await call(accept, bob.session, bound, 403);
  assert.equal(await current(bob.session), "default");
  assert.equal((await call("/role", bob.session)).data, "viewer");
  await call(grant, other, { role: "editor" }, 200, "PUT");
  await call(grant, alice, {}, 404, "DELETE");
  assert.equal((await call("/role", bob.session)).data, "editor");
  await call("/api/members/" + bobId, alice, { isAdmin: true }, 200, "PATCH");
  assert.equal((await call("/api/me", bob.session)).data.isAdmin, false);
  const parallel = (await call("/api/login", {}, { email, password })).session;
  assert.equal(await current(parallel), design);
  await call(orgs + "/default/switch", parallel, {});
  const bobCli = await mint(bob.session);
  await call(orgs + "/" + design + "/switch", bob.session, {});
  assert.equal((await call("/api/me", bob.session)).data.isAdmin, true);
  const designCli = await mint(bob.session);
  await call("/api/members/" + bobId, other, { disabled: true }, 200, "PATCH");
  await call("/api/me", bearer(bobCli.token), undefined, 401);
  await call(orgs, parallel, undefined, 401);
  assert.equal((await call("/admin", bearer(designCli.token))).data, design);
  assert.equal(await current(bob.session), design);
  await call(accept, bob.session, { token: await invite(other, email) }, 403);
  assert.equal((await call(orgs, bob.session)).data.organizations.length, 1);
  await call("/api/members/" + bobId, other, { disabled: false }, 200, "PATCH");
  await call("/api/me", bearer(bobCli.token), undefined, 401);
  await call(orgs, parallel, undefined, 401);
  const rotated = await call("/api/password", alice, { currentPassword: owner.password, newPassword: random() });
  assert.equal(await current(rotated.session), design);
  await call("/api/me", bearer(cli.token), undefined, 401);
  await call("/api/me", bearer(second.token), undefined, 401);
});

test("someone disabled everywhere can join another organization with their existing password", async t => {
  setting(t, "MILK_SIGNUP_ENABLED", "true");
  const { call, bootstrap } = await setup(t);
  const { session: alice } = await bootstrap();
  const bob = { name: "Bob", email: "bob@example.org", password: random() };
  const invite = async () => (await call("/api/invites", alice, { email: bob.email })).data.token;
  const { data: { user } } = await call("/api/join", {}, { ...bob, token: await invite() });
  await call("/api/members/" + user.id, alice, { disabled: true }, 200, "PATCH");
  await call("/api/login", {}, { email: bob.email, password: bob.password }, 401);
  // The organization that disabled them decides when they come back.
  await call("/api/join", {}, { ...bob, token: await invite() }, 401);

  const design = (await call("/api/organizations", alice, { name: "Design" })).data.current;
  const token = await invite();
  await call("/api/join", {}, { ...bob, password: random(), token }, 401);
  const joined = await call("/api/join", {}, { ...bob, token });
  assert.deepEqual(joined.data, { user, isAdmin: false });
  const { current, organizations } = (await call("/api/organizations", joined.session)).data;
  assert.equal(current, design);
  assert.equal(organizations.length, 1);

  await call("/api/members/" + user.id, alice, { disabled: true }, 200, "PATCH");
  const own = await call("/api/register", {}, { ...bob, organization: "Studio" });
  assert.deepEqual(own.data, { user, isAdmin: true });
  await call("/api/register", {}, { ...bob, organization: "Again" }, 401);
});

test("disabling an admin revokes the invitations they issued", async t => {
  const { call, bootstrap } = await setup(t);
  const { session: alice } = await bootstrap();
  const invite = async (session: Headers) => (await call("/api/invites", session, {})).data.token;
  const join = async (token: string, name: string, status = 200) => call("/api/join", {},
    { name, email: name.toLowerCase() + "@example.org", password: random(), token }, status);
  const bob = await join(await invite(alice), "Bob");
  const member = "/api/members/" + bob.data.user.id;
  await call(member, alice, { isAdmin: true }, 200, "PATCH");
  const [kept, revoked] = [await invite(alice), await invite(bob.session)];
  await call(member, alice, { disabled: true }, 200, "PATCH");
  assert.equal((await call("/api/invites", alice)).data.invites.length, 1);
  await join(revoked, "Robert", 401);
  await join(kept, "Carol");
});
