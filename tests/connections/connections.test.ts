import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { createAuth } from "../../apps/server/src/auth/index.js";
import { MetadataStore, migrate } from "../../apps/server/src/base/index.js";
import { registerConnections } from "../../apps/server/src/connections/index.js";
import { mount } from "../../apps/server/src/connections/routes.js";
import { endpoint, publicAddress } from "../../apps/server/src/connections/network.js";
import {
  ApiErrorSchema, ManifestSchema, routes, type Operation, type Output,
} from "../../packages/core/src/index.js";
import { cluster } from "../auth/cluster.js";
import { crispyName, provider, tenders } from "./provider.js";

const random = () => randomBytes(32).toString("hex");
const url = "https://synthetic.example/mcp";
const crispy = "crispy@1";
const recipe = "directory@1";

test("only public HTTPS endpoints, including checked DNS addresses", () => {
  assert.equal(endpoint(url).href, url);
  for (const address of [
    "127.0.0.1", "0.0.0.0", "169.254.169.254", "100.100.100.200", "192.168.1.2",
    "172.20.0.1", "10.0.0.2", "168.63.129.16", "::1", "::ffff:7f00:1", "fc00::1",
    "fe80::1", "2002:7f00:1::", "2001:db8::1", "64:ff9b::1",
  ]) assert.equal(publicAddress(address), false, address);
  assert.ok(publicAddress("1.1.1.1") && publicAddress("2606:4700:4700::1111"));
  for (const address of [
    "http://synthetic.example", "https://localhost", "https://0x7f000001", "https://[::1]",
    "https://metadata.google.internal", url + "?x", url + "#x", "https://user@synthetic.example",
  ]) assert.throws(() => endpoint(address), { code: "UNSAFE_ENDPOINT" });
});

test("personal MCP connections with real workspace sessions", async t => {
  const pool = cluster(t);
  await migrate(pool);
  const { open, state } = await provider(t);
  const app = new Hono();
  const secret = random();
  const publicOrigin = "https://milk.example";
  const bootstrapToken = random();
  const auth = createAuth({ pool, publicOrigin, secret, bootstrapToken });
  auth.register(app);
  const deps = { pool, secret, requireActor: auth.requireActor, requireAdmin: auth.requireAdmin };
  const runtime = mount(app, { ...deps, crispyUrl: url }, open);
  const personal = [random(), random()];
  const transient = random();

  async function request<K extends Operation>(
    op: K, cookie = "", input?: object, connector = crispy, status = 200,
  ) {
    const route = routes[op];
    const response = await app.request(publicOrigin + route.path.replace(":connector", connector), {
      method: route.method, headers: { cookie, origin: publicOrigin, "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, status, op + " returned " + response.status);
    const text = await response.text();
    assert.ok([...personal, transient].every(value => !text.includes(value)));
    const data = JSON.parse(text);
    if (status === 200) route.output.parse(data);
    else ApiErrorSchema.parse(data);
    return {
      data: data as Output<K>,
      cookie: response.headers.getSetCookie().map(item => item.split(";")[0]).join("; "),
    };
  }
  async function join(name: string, token: string) {
    const { data, cookie } = await request("join", "", {
      name, email: name + "@milk.local", password: random(), token,
    });
    return { id: data.user!.id, cookie };
  }
  const owner = await join("admin", bootstrapToken);
  const member = await join("member", (await request("invite", owner.cookie, {})).data.token);
  const manifest = ManifestSchema.parse({
    app: "dashboard", frontend: "web",
    connections: {
      crispy: { connector: crispy, identity: "viewer", allow: [crispyName, "write"] },
      directory: { connector: recipe, identity: "viewer", allow: ["lookup"] },
      next: { connector: "directory@2", identity: "viewer", allow: ["lookup"] },
    },
  });
  await new MetadataStore(pool).transaction(async db => {
    await db.query(`INSERT INTO milk.apps(id,slug,name,owner_id,revision_id)
      VALUES ('app','dashboard','Dashboard',$1,'live')`, [owner.id]);
    await db.query(`INSERT INTO milk.revisions(id,app_id,author_id,base_version,manifest,source,assets)
      VALUES ('live','app',$1,0,$2,'{}','{}')`, [owner.id, manifest]);
    await db.query(`INSERT INTO milk.activations(app_id,version,revision_id,actor_id)
      VALUES ('app',1,'live',$1)`, [owner.id]);
    await db.query("INSERT INTO milk.app_members VALUES ('app',$1,'viewer')", [member.id]);
  });
  const scope = {
    appId: "app", revisionId: "live", environment: "production" as const, actorId: owner.id,
    call: { alias: "crispy", tool: crispyName, input: { deadline_within_days: 7 } },
  };
  const lookup = { ...scope, call: { alias: "directory", tool: "lookup", input: { q: "demo" } } };
  const connect = (cookie: string, token: string, id = crispy) =>
    request("connect", cookie, { credentials: { token } }, id);

  await t.test("catalog before connection, admin only import and explicit approval", async () => {
    await request("catalog", "", undefined, crispy, 401);
    const catalog = (await request("catalog", member.cookie)).data;
    assert.deepEqual(catalog.connectors, [{ id: crispy, name: "Crispy", tools: [crispyName] }]);
    await assert.rejects(runtime.call(scope), { code: "DISCONNECTED" });
    const input = { url, token: transient };
    const registration = { ...input, id: recipe, name: "Directory", tools: ["lookup"] };
    await request("discover", member.cookie, input, crispy, 403);
    await request("registerConnector", member.cookie, registration, crispy, 403);
    await request("discover", owner.cookie, { url: "https://127.0.0.1" }, crispy, 400);
    assert.equal(state.requests, 0);
    const { tools } = (await request("discover", owner.cookie, input)).data;
    assert.deepEqual(tools.map(tool => tool.name), [crispyName, "lookup"]);
    await request("registerConnector", owner.cookie, { ...registration, tools: ["write"] }, crispy, 403);
    state.mode = "drift";
    await request("registerConnector", owner.cookie, registration, crispy, 409);
    state.mode = "normal";
    await request("registerConnector", owner.cookie, { ...registration, id: "directory@2" }, crispy, 409);
    await request("registerConnector", owner.cookie, registration);
    await request("discover", owner.cookie, input);
    await request("registerConnector", owner.cookie, registration, crispy, 409);
    await request("registerConnector", owner.cookie, { ...registration, id: "directory@2" });
    await request("registerConnector", owner.cookie, { ...registration, id: crispy }, crispy, 409);
    assert.ok((await runtime.tools(recipe))[0].outputSchema);
    assert.deepEqual((await request("connections", owner.cookie)).data.connections, []);
    assert.ok(!JSON.stringify((await pool.query("SELECT * FROM milk.connectors")).rows).includes(transient));
    await assert.rejects(runtime.call(lookup), { code: "DISCONNECTED" });
  });

  await t.test("session isolation, encryption, nullable data, per-version binding and restart", async () => {
    await request("connect", owner.cookie, { credentials: { key: random() } }, crispy, 400);
    await connect(owner.cookie, personal[0]);
    assert.deepEqual((await request("connections", member.cookie)).data.connections, []);
    await connect(member.cookie, personal[1]);
    await assert.rejects(runtime.call(lookup), { code: "DISCONNECTED" });
    await connect(owner.cookie, personal[0], recipe);
    await assert.rejects(runtime.call({ ...lookup, call: { ...lookup.call, alias: "next" } }),
      { code: "DISCONNECTED" });
    const rows = (await pool.query("SELECT * FROM milk.user_connections")).rows;
    assert.equal(rows.length, 3);
    assert.ok(personal.every(value => !JSON.stringify(rows).includes(value)));
    const restarted = mount(new Hono(), { ...deps, crispyUrl: url }, open);
    assert.deepEqual(await restarted.call(scope), tenders);
    assert.deepEqual(await runtime.call({ ...scope, actorId: member.id }), tenders);
    assert.ok(state.calls.every((call, i) => call.authorization === "Bearer " + personal[i]));
    assert.deepEqual(state.calls.map(c => c.args), [scope.call.input, scope.call.input]);
    assert.deepEqual(await runtime.call(lookup), { total: 2 });
    assert.equal((await runtime.status(owner.id, manifest))[1].status, "ready");
    assert.equal((await runtime.status(member.id, manifest))[1].status, "disconnected");
    state.mode = "empty";
    assert.deepEqual(await runtime.call(scope), { count: 0, tenders: [] });
    state.mode = "normal";
  });

  await t.test("status checks the exact approved version locally, including after key rotation", async () => {
    const before = state.requests;
    const rotated = mount(new Hono(), { ...deps, secret: random(), crispyUrl: url }, open);
    const statuses = async (service: typeof runtime) =>
      (await service.status(owner.id, manifest)).map(item => item.status);
    assert.deepEqual(await statuses(runtime), ["error", "ready", "disconnected"]);
    assert.deepEqual(await statuses(rotated), ["error", "disconnected", "disconnected"]);
    assert.equal(state.requests, before);
  });

  await t.test("no network for previews, stale revisions, wrong tools or invalid input", async () => {
    const before = state.requests;
    await assert.rejects(runtime.call({ ...scope, environment: "preview" }), { code: "PREVIEW_DENIED" });
    await assert.rejects(runtime.call({ ...scope, revisionId: "other" }), { code: "FORBIDDEN" });
    for (const tool of ["write", "lookup"]) {
      await assert.rejects(runtime.call({ ...scope, call: { ...scope.call, tool } }), { code: "TOOL_DENIED" });
    }
    const invalid: Array<Record<string, string | number | boolean>> = [{ q: "x" }, { q: 2 }, { q: "test", extra: true }];
    for (const input of invalid) {
      await assert.rejects(runtime.call({ ...lookup, call: { ...lookup.call, input } }), { code: "INVALID_REQUEST" });
    }
    for (const input of [{ deadline_within_days: 0 }, { deadline_within_days: 8 }]) {
      await assert.rejects(runtime.call({ ...scope, call: { ...scope.call, input } }), { code: "INVALID_REQUEST" });
    }
    const moved = registerConnections(new Hono(), { ...deps, crispyUrl: "https://other.example/mcp" });
    await assert.rejects(moved.call(scope), { code: "DISCONNECTED" });
    const unconfigured = registerConnections(new Hono(), { ...deps, crispyUrl: "" });
    await assert.rejects(unconfigured.call(scope), { code: "UNAVAILABLE" });
    assert.equal(state.requests, before);
  });

  await t.test("current editor previews use only validated fixtures from their own revision", async () => {
    const before = state.requests;
    const tender = {
      opportunityId: "demo-01", externalId: null, title: "Exemple fictif · Mobilier",
      buyer: null, deadline: "2030-04-10T12:00:00Z", daysLeft: 3,
    };
    const synthetic = { count: 1, tenders: [tender] };
    const fixtures = {
      crispy: { [crispyName]: synthetic, write: synthetic },
      directory: { lookup: { total: 42 } },
      undeclared: { [crispyName]: synthetic },
    };
    async function revision(id: string, data: object, version = 1) {
      const source = { "milk/fixtures.json": Buffer.from(JSON.stringify(data)).toString("base64") };
      await pool.query(`INSERT INTO milk.revisions(id,app_id,author_id,base_version,manifest,source,assets)
        VALUES ($1,'app',$2,$3,$4,$5,'{}')`, [id, owner.id, version, manifest, source]);
    }
    await revision("preview", fixtures);
    await revision("stale", fixtures, 0);
    await revision("missing", {});
    await revision("invalid", { crispy: { [crispyName]: {
      count: 1, tenders: [{ ...tender, daysLeft: "3" }],
    } } });
    await revision("nullable", { crispy: { [crispyName]: tenders } });
    await revision("large", { ...fixtures, other: "x".repeat(262144) });
    const ctx = { ...scope, environment: "preview" as const, revisionId: "preview" };
    assert.deepEqual(await runtime.call(ctx), synthetic);
    assert.deepEqual(await runtime.call({ ...ctx, revisionId: "nullable" }), tenders);
    for (const call of [
      { ...scope.call, alias: "undeclared" },
      { ...scope.call, tool: "write" },
      { ...scope.call, input: { deadline_within_days: 8 } },
    ]) {
      await assert.rejects(runtime.call({ ...ctx, call }), { code: "PREVIEW_DENIED" });
    }
    const viewer = { ...ctx, actorId: member.id };
    await assert.rejects(runtime.call(viewer), { code: "PREVIEW_DENIED" });
    await pool.query("UPDATE milk.app_members SET role='editor' WHERE user_id=$1", [member.id]);
    assert.deepEqual(await runtime.call({ ...viewer, call: lookup.call }), { total: 42 });
    for (const revisionId of ["live", "stale", "missing", "invalid", "large"]) {
      await assert.rejects(runtime.call({ ...ctx, revisionId }), { code: "PREVIEW_DENIED" });
    }
    await assert.rejects(runtime.call({ ...ctx, environment: "production" }), { code: "FORBIDDEN" });
    assert.equal(state.requests, before);
  });

  await t.test("drift, redirects, cursor cycles, provider errors and unsafe replies fail closed", async () => {
    const before = state.calls.length;
    const failures = {
      renamed: "TOOL_CHANGED", hints: "TOOL_CHANGED",
      drift: "TOOL_CHANGED", redirect: "UNAVAILABLE", repeat: "INVALID_RESPONSE",
      unauthorized: "DISCONNECTED", write: "TOOL_CHANGED", wrongId: "INVALID_RESPONSE",
    };
    for (const [mode, code] of Object.entries(failures)) {
      state.mode = mode;
      await assert.rejects(runtime.call(mode === "write" || mode === "renamed" ? scope : lookup), { code });
    }
    assert.equal(state.calls.length, before);
    for (const mode of ["echo", "error", "large", "invalid"]) {
      state.mode = mode;
      await assert.rejects(runtime.call(lookup), { code: "INVALID_RESPONSE", message: "Invalid connector response" });
    }
    state.mode = "normal";
  });

  await t.test("revocation during discovery, membership loss and actor-bound ciphertext", async () => {
    const before = state.calls.length;
    state.duringList = async () => { await request("disconnect", member.cookie, {}); };
    await assert.rejects(runtime.call({ ...scope, actorId: member.id }), { code: "DISCONNECTED" });
    state.duringList = async () => {};
    await assert.rejects(runtime.call({ ...scope, actorId: member.id }), { code: "DISCONNECTED" });
    assert.equal(state.calls.length, before);
    assert.deepEqual(await runtime.call(scope), tenders);
    await connect(member.cookie, personal[1]);
    await pool.query(`UPDATE milk.user_connections SET ciphertext=(
      SELECT ciphertext FROM milk.user_connections WHERE user_id=$1 AND connector=$2
    ) WHERE user_id=$3 AND connector=$2`, [owner.id, crispy, member.id]);
    await assert.rejects(runtime.call({ ...scope, actorId: member.id }), { code: "DISCONNECTED" });
    await pool.query("DELETE FROM milk.app_members WHERE user_id=$1", [member.id]);
    await assert.rejects(runtime.call({ ...scope, actorId: member.id }), { code: "FORBIDDEN" });
    await pool.query("UPDATE milk.workspace_members SET disabled=true WHERE user_id=$1", [owner.id]);
    await assert.rejects(runtime.call(scope), { code: "FORBIDDEN" });
  });
});
