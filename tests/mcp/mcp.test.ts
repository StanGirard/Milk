import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { test } from "node:test";
import { Hono } from "hono";
import { Pool } from "pg";
import { registerMcp } from "../../apps/server/src/mcp/index.js";
import { change, review } from "../../apps/server/src/mcp/project.js";
import { fixture } from "../tenant-runtime/fixture.js";

const origin = "https://milk.example";
const revision = "2026-07-28";
const meta = {
  "io.modelcontextprotocol/protocolVersion": revision,
  "io.modelcontextprotocol/clientCapabilities": {},
};
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Member = Fixture["owner"];

async function setup(t: Parameters<typeof fixture>[0]) {
  const context = await fixture(t);
  const { app, owner } = context;

  async function post(body: unknown, headers: Record<string, string> = {}) {
    const response = await app.request(origin + "/mcp", {
      method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : undefined };
  }
  async function agent(member: Member) {
    const { token } = await member.request("tokens", "POST", { name: "agent" });
    const authorization = "Bearer " + token;
    return async (name: string, input: object = {}) => {
      const { status, body } = await post(
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: input, _meta: meta } },
        { authorization, "MCP-Protocol-Version": revision, "Mcp-Method": "tools/call", "Mcp-Name": name });
      assert.equal(status, 200);
      const { content: [{ text }], isError } = body.result;
      return isError ? { error: text as string } : text.startsWith("{") ? JSON.parse(text) : text;
    };
  }
  const { token } = await owner.request("tokens", "POST", { name: "protocol" });
  return { ...context, post, agent, authorization: "Bearer " + token };
}

test("read_data forwards a page without inventing a total when the upstream count is unknown", async t => {
  const app = new Hono();
  const pool = new Pool();
  t.after(() => pool.end());
  const rows = [{ id: "3" }, { id: "4" }];
  app.get("/api/apps/ventes", c => c.json({ version: 2, revisionId: "current" }));
  app.get("/api/apps/ventes/data/notes", c => {
    assert.deepEqual({ ...c.req.query() }, { revisionId: "current", limit: "2", offset: "2", sort: "id", direction: "asc" });
    return c.json({ rows });
  });
  registerMcp(app, { pool, publicOrigin: origin,
    requireActor: async () => ({ id: "a", name: "Camille", email: "camille@example.org" }) });
  const result = await app.request(origin + "/mcp", {
    method: "POST",
    headers: { authorization: "Bearer example", "content-type": "application/json",
      accept: "application/json, text/event-stream", "MCP-Protocol-Version": revision,
      "Mcp-Method": "tools/call", "Mcp-Name": "read_data" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
      name: "read_data", arguments: { slug: "ventes", table: "notes", limit: 2, offset: 2, sort: "id", direction: "asc" }, _meta: meta,
    } }),
  });
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse((await result.json()).result.content[0].text), { rows });
});

test("serves current and earlier MCP clients without a session", async t => {
  const { post, authorization, app, owner } = await setup(t);
  const auth = { authorization };
  const legacy = (method: string, params?: object, id: number | undefined = 7) =>
    post({ jsonrpc: "2.0", id, method, params }, { ...auth, "MCP-Protocol-Version": "2025-06-18" });

  // Earlier handshake.
  for (const [requested, negotiated] of [["2025-06-18", "2025-06-18"], ["2025-11-25", "2025-11-25"], ["2024-11-05", "2025-11-25"]]) {
    const { status, body, headers } = await post({
      jsonrpc: "2.0", id: 0, method: "initialize",
      params: { protocolVersion: requested, capabilities: {}, clientInfo: { name: "test", version: "1" } },
    }, auth);
    assert.equal(status, 200);
    assert.equal(body.id, 0);
    assert.equal(body.result.protocolVersion, negotiated);
    assert.match(body.result.instructions, /read_guide/);
    assert.equal(headers.get("mcp-session-id"), null);
    assert.equal(headers.get("cache-control"), "no-store");
  }
  const notice = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, auth);
  assert.deepEqual([notice.status, notice.body], [202, undefined]);
  assert.deepEqual((await legacy("ping")).body.result, {});
  const listed = (await legacy("tools/list")).body.result;
  assert.deepEqual(Object.keys(listed), ["tools"]);
  const legacyResources = (await legacy("resources/list")).body.result.resources;
  assert.equal(legacyResources.length, 5);
  assert.deepEqual((await legacy("resources/templates/list")).body.result.resourceTemplates, []);
  assert.equal((await legacy("tools/call", { name: "absent" })).body.error.code, -32602);

  // Current protocol. Each request stands alone.
  const modern = (method: string, params: object = {}, headers: Record<string, string> = {}) =>
    post({ jsonrpc: "2.0", id: "a", method, params: { ...params, _meta: meta } },
      { ...auth, "MCP-Protocol-Version": revision, "Mcp-Method": method, ...headers });
  const discovered = (await modern("server/discover")).body.result;
  assert.equal(discovered.resultType, "complete");
  assert.deepEqual(discovered.supportedVersions, [revision, "2025-11-25", "2025-06-18"]);
  assert.equal(discovered._meta["io.modelcontextprotocol/serverInfo"].name, "milk");
  assert.deepEqual(discovered.capabilities.extensions["io.modelcontextprotocol/skills"], {});
  assert.ok(discovered.capabilities.resources);
  const skills = (await modern("skills/list")).body.result;
  assert.equal(skills.resultType, "complete");
  assert.equal(skills.cacheScope, "private");
  assert.equal(skills.skills.length, 5);
  assert.deepEqual((await modern("resources/list")).body.result.resources, legacyResources);
  for (const skill of skills.skills) {
    const { uri, frontmatter, resources } = skill;
    const text = readFileSync("skills/" + frontmatter.name + "/SKILL.md", "utf8");
    assert.deepEqual(frontmatter, parse(text.split("---")[1]));
    assert.equal(uri, "skill://milk/" + frontmatter.name + "/SKILL.md");
    assert.deepEqual(resources, [{ uri, size: Buffer.byteLength(text), digest: "sha256:" + createHash("sha256").update(text).digest("hex") }]);
    assert.deepEqual((await modern("skills/get", { uri })).body.result.skill, skill);
    assert.equal((await modern("resources/read", { uri })).body.error.code, -32020);
    assert.deepEqual((await modern("resources/read", { uri }, { "Mcp-Name": uri })).body.result.contents, [{ uri, mimeType: "text/markdown", text }]);
    assert.equal((await legacy("resources/read", { uri })).body.result.contents[0].text, text);
    assert.equal((await legacy("tools/call", { name: "read_guide", arguments: { skill: frontmatter.name } })).body.result.content[0].text, text);
  }
  for (const uri of ["file:///etc/hosts", "skill://milk/../milk-data/SKILL.md", "skill://milk/missing/SKILL.md"]) {
    assert.equal((await modern("skills/get", { uri })).body.error.code, -32602);
    assert.equal((await modern("resources/read", { uri }, { "Mcp-Name": uri })).body.error.code, -32602);
  }
  const current = (await modern("tools/list")).body.result;
  assert.deepEqual(current.tools, listed.tools);
  assert.equal(current.cacheScope, "private");
  for (const item of current.tools) {
    assert.match(item.name, /^[a-z_]+$/);
    assert.equal(item.inputSchema.type, "object");
    assert.equal(item.inputSchema.additionalProperties, false);
    assert.equal(typeof item.annotations.openWorldHint, "boolean");
  }
  const encoded = "=?base64?" + Buffer.from("list_apps").toString("base64") + "?=";
  const named = await modern("tools/call", { name: "list_apps", arguments: {} }, { "Mcp-Name": encoded });
  assert.equal(named.body.result.resultType, "complete");
  const missing = await modern("initialize");
  assert.deepEqual([missing.status, missing.body.error.code], [404, -32601]);

  // Refused requests keep the error a client needs to recover.
  const request = { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta } };
  const sent = { ...auth, "MCP-Protocol-Version": revision, "Mcp-Method": "tools/list" };
  const older = { ...meta, "io.modelcontextprotocol/protocolVersion": "1900-01-01" };
  for (const [body, headers, code] of [
    [request, { ...sent, "MCP-Protocol-Version": "2025-06-18" }, -32020],
    [request, { ...sent, "Mcp-Method": "tools/call" }, -32020],
    [{ ...request, method: "tools/call", params: { name: "list_apps", _meta: meta } }, { ...sent, "Mcp-Method": "tools/call" }, -32020],
    [{ ...request, params: {} }, sent, -32602],
    [{ ...request, params: { _meta: { "io.modelcontextprotocol/protocolVersion": revision } } }, sent, -32602],
    [{ ...request, params: { _meta: older } }, { ...sent, "MCP-Protocol-Version": "1900-01-01" }, -32022],
    [[request], sent, -32600],
    [{ jsonrpc: "2.0", id: 1, result: {} }, sent, -32600],
    ["{", sent, -32700],
  ] as const) {
    const { status, body: { error } } = await post(body, headers);
    assert.deepEqual([status, error.code], [400, code]);
    if (code === -32022) assert.deepEqual(error.data, { supported: discovered.supportedVersions, requested: "1900-01-01" });
  }

  // Only an active token opens the endpoint, never a browser session.
  const denied = await post(request, {});
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get("www-authenticate")!, /^Bearer/);
  assert.equal((await post(request, { ...sent, authorization: "Bearer " + "x".repeat(43) })).status, 401);
  assert.equal((await post(request, { ...sent, origin: "https://other.example" })).status, 403);
  assert.equal((await post(request, { ...sent, cookie: "a=b" })).status, 403);
  assert.equal((await post("x".repeat(12 * 1024 * 1024 + 1), sent)).status, 413);
  for (const method of ["GET", "DELETE"]) {
    const response = await app.request(origin + "/mcp", { method });
    assert.deepEqual([response.status, response.headers.get("allow")], [405, "POST"]);
  }
  const { tokens } = await owner.request("tokens");
  await owner.request("tokens/" + tokens[0].id, "DELETE", {});
  assert.equal((await post(request, sent)).status, 401);
});

const page = "<!doctype html><title>Repas</title><script src=\"/sdk.js\"></script><h1>Où mange-t-on ?</h1>";
const schema = "tables:\n  choices:\n    visibility: team\n    columns: { place: text }\n";

test("registry resolution for check, draft and update is pinned, transitive and preserves local CSS", async t => {
  const { agent, owner } = await setup(t);
  const call = await agent(owner);
  const { blocks, registryRevision } = await call("list_blocks", { names: ["brief", "triage"] });
  assert.deepEqual(blocks.map((b: {name: string}) => b.name), ["deadlines", "brief", "triage"]);
  const input = {
    slug: "revue", blocks: ["brief", "triage"], registryRevision,
    files: [{ path: "web/index.html", content: '<!doctype html><title>Revue</title><script type="module">import {brief} from "./milk-ui/brief.js";document.body.append(brief([]))</script>' }],
  };
  assert.match((await call("check_app", { ...input, blocks: ["unknown"] })).error, /^UNKNOWN_BLOCK/);
  assert.match((await call("create_app", { ...input, registryRevision: "0000000000000000" })).error, /^REGISTRY_CHANGED/);
  assert.equal((await call("check_app", { ...input, blocks: undefined })).codeValid, false);
  const checked = await call("check_app", input);
  assert.equal(checked.codeValid, true);
  assert.equal((await call("list_apps")).apps.length, 0);
  const result = await call("create_app", input);
  assert.equal(result.preview, true);
  assert.deepEqual(result.registry, checked.registry);
  const update = await call("update_app", {
    slug: input.slug, basedOn: result.revisionId, blocks: ["triage", "brief", "data-table"],
    files: [{path:"web/milk-ui/brief.css",content:"h1{color:navy}"}],
  });
  assert.deepEqual(update.registry.preserved, ["web/milk-ui/brief.css"]);
  const source = await call("read_files", { slug: input.slug, revisionId: update.revisionId });
  assert.match(source, /h1\{color:navy\}/);
  assert.equal(source.match(/href="\.\/milk-ui\/brief.css"/g)?.length, 1);
  assert.equal(source.match(/src="\/sdk.js"/g)?.length, 1);
  assert.match(source, /=== web\/milk-ui\/deadlines.js ===/);
  assert.match(source, /=== web\/milk-ui\/data-table.js ===/);
  assert.match(source, /=== web\/milk-ui\/LICENSE.txt ===/);
});

test("two agents can check a typed model change without writing, keep live data and restore the old shape", async t => {
  const { agent, owner, api, pool, invite } = await setup(t);
  const call = await agent(owner);
  const editor = await invite("expert");
  const second = await agent(editor);
  const slug = "atelier";
  const path = "milk/schema.ts";
  const model = 'export default { tables: { orders: { visibility: "personal", columns: { title: "text" } } } } as const;';
  const files = [
    { path, content: model },
    { path: "web/index.html", content: '<!doctype html><title>Dossiers</title><milk-table table="orders" detail="auto"></milk-table>' },
  ];
  assert.match((await call("check_app", { slug, files: [...files, { path: "milk/schema.yaml", content: schema }] })).error, /^AMBIGUOUS_SCHEMA/);
  const noCode = await call("check_app", { slug, files: [files[1], { path, content: 'export default { tables: makeTables() };' }] });
  assert.match(noCode.error, /^INVALID_FILE: milk\/schema.ts:1/);
  const first = await call("create_app", { slug, blocks: ["table"], files, mode: "publish" });
  assert.equal(first.version, 1, first.error);
  await owner.request("apps/atelier/members/" + editor.id, "PUT", { role: "editor" });
  const { rows: [{ id: appId }] } = await pool.query("select id from milk.apps where slug='atelier'");
  const scope = { appId, actorId: owner.id, environment: "production" as const, revisionId: first.revisionId };
  await api.query({ ...scope, query: { action: "insert", table: "orders", values: { title: "Hêtre" } } });
  const proposal = { slug, basedOn: first.revisionId,
    edits: [{ path, find: 'title: "text"', replace: 'title: "text", total: "number"' }] };
  const check = await second("check_app", proposal);
  assert.deepEqual(check.migration, { status: "additive", version: 1, create: [], add: ["orders.total number"], conflicts: [] });
  assert.equal(check.canPublish, true);
  assert.equal((await call("get_app", { slug })).revisions.length, 1);
  const rejected = await second("check_app", { ...proposal, edits: [{ path, find: '"text"', replace: '"number"' }] });
  assert.equal(rejected.canPublish, false);
  assert.match(rejected.migration.conflicts[0], /orders.title changed from text to number/);
  const draft = await second("update_app", proposal);
  assert.equal(draft.basedOnVersion, 1, draft.error);
  const describe = { action: "describe" as const, table: "orders" };
  assert.deepEqual((await api.query({ ...scope, query: describe }))[0].columns, { title: "text" });
  const renewed = await call("update_app", { slug, basedOn: draft.revisionId,
    edits: [{ path: "web/index.html", find: "Dossiers", replace: "Atelier" }] });
  const live = await call("publish_update", { slug, revisionId: renewed.revisionId });
  assert.equal(live.version, 2, live.error);
  const data = await api.query({ ...scope, revisionId: renewed.revisionId,
    query: { action: "select", table: "orders", columns: "title,total" } });
  assert.deepEqual(data, [{ title: "Hêtre", total: null }]);
  const restored = await call("rollback_app", { slug, revisionId: first.revisionId });
  assert.equal(restored.version, 3);
  assert.deepEqual((await api.query({ ...scope, query: describe }))[0].columns, { title: "text" });
  const reintroduce = await second("check_app", proposal);
  assert.deepEqual(reintroduce.migration.restore, ["orders.total"]);
  const bad = { ...proposal, edits: [{ path, find: 'title: "text"', replace: 'title: "text", total: "text"' }] };
  const plan = await second("check_app", bad);
  assert.equal(plan.canPublish, false);
  assert.equal(plan.migration.status, "incompatible");
  assert.match(plan.migration.conflicts[0], /orders.total conflicts with its earlier type/);
  const conflict = await call("update_app", bad);
  assert.match(conflict.error, /^INCOMPATIBLE_SCHEMA/);
});

test("MCP rejects a change to compiled input in an otherwise editable direct project", () => {
  const base = change({ source: {}, assets: {} }, { files: [
    { path: "milk.yaml", content: "app: panneau\nfrontend: web\n" },
    { path: "src/main.ts", content: 'const x = "a"' }, { path: "web/index.html", content: page },
  ] });
  base.assets["bundle.js"] = Buffer.from('const x="a"').toString("base64");
  const mixed = { ...base, frontend: "web" };
  assert.throws(() => change(mixed, { files: [{ path: "src/main.ts", content: 'const x = "b"' }] }), {code:"BUILD_REQUIRED"});
  assert.ok(change(mixed, { edits: [{ path: "web/index.html", find: "Repas", replace: "A" }] }));
});

test("an agent creates, previews, publishes, shares and rolls back an app", async t => {
  const { owner, invite, agent, api, pool } = await setup(t);
  const call = await agent(owner);
  const guide = await call("read_guide");
  assert.match(guide, /You act for owner in the organization Mon organisation/);
  assert.match(guide, /https:\/\/milk\.example\/registry\//);

  const created = await call("create_app", {
    slug: "repas", mode: "publish", name: "Repas d’équipe", description: "Le choix du midi",
    files: [{ path: "./web/index.html", content: page }, { path: "milk/schema.yaml", content: schema },
      { path: "web/dot.png", content: "iVBORw0KGgo=", encoding: "base64" }],
  });
  assert.deepEqual([created.url, created.version, created.access], [origin + "/apps/repas", 1, "private"]);
  const detail = await owner.request("apps/repas");
  assert.deepEqual([detail.name, detail.database, detail.tables], ["Repas d’équipe", "ready", ["choices"]]);
  assert.match((await call("create_app", { slug: "repas", files: [{ path: "web/index.html", content: page }] })).error,
    /^SLUG_TAKEN: .+[^.]\. Choose another slug\.$/);
  const { apps } = await call("list_apps");
  assert.deepEqual(apps.map((item: { slug: string }) => item.slug), ["repas"]);

  // Previews build on each other and leave the live app untouched.
  const first = await call("update_app", {
    slug: "repas", edits: [{ path: "web/index.html", find: "Où mange-t-on ?", replace: "$& Midi" }],
    files: [{ path: "web/app.js", content: "export {}" }],
  });
  assert.equal(first.previewUrl, origin + "/apps/repas/preview/" + first.revisionId);
  const second = await call("update_app", {
    slug: "repas", basedOn: first.revisionId, remove: ["web/dot.png"],
    files: [{ path: "milk/schema.yaml", content: schema.replace("place: text", "place: text, day: text") }],
  });
  assert.deepEqual(second.changes, ["+ column choices.day text"]);
  assert.ok((await call("read_files", { slug: "repas", paths: ["web/index.html"] })).includes("Où mange-t-on ?</h1>"));
  const draft = await call("read_files", { slug: "repas", revisionId: second.revisionId });
  assert.match(draft, /=== web\/app\.js ===/);
  assert.ok(draft.includes("<h1>$& Midi</h1>"));
  assert.ok(!draft.includes("dot.png"));

  const published = await call("publish_update", { slug: "repas", revisionId: second.revisionId });
  assert.deepEqual([published.version, published.url], [2, created.url]);
  assert.match((await call("update_app", { slug: "repas", basedOn: first.revisionId, remove: ["web/app.js"] })).error, /^VERSION_CONFLICT/);
  assert.match((await call("publish_update", { slug: "repas", revisionId: first.revisionId })).error, /^VERSION_CONFLICT.*update_app/);
  const repeated = await call("publish_update", { slug: "repas", revisionId: second.revisionId });
  assert.deepEqual([repeated.version, repeated.note], [2, "Already live"]);
  assert.match((await call("publish_update", { slug: "repas", revisionId: created.revisionId })).error, /rollback_app/);
  assert.match((await call("rollback_app", { slug: "repas", revisionId: second.revisionId })).error, /already live/);
  assert.match((await call("rollback_app", { slug: "repas", revisionId: first.revisionId })).error, /publish_update/);
  assert.match((await call("update_app", { slug: "repas", files: [{ path: "milk/schema.yaml", content: "tables: {}" }] })).error,
    /^INCOMPATIBLE_SCHEMA.*only add/);

  const { app: appId } = (await pool.query("select id as app from milk.apps where slug='repas'")).rows[0];
  await api.query({ actorId: owner.id, appId, environment: "production", revisionId: second.revisionId,
    query: { table: "choices", action: "insert", values: [{ place: "Marché" }, { place: "Cantine" }] } });
  const data = await call("read_data", { slug: "repas", table: "choices", limit: 1 });
  assert.deepEqual([data.total, data.rows.length], [2, 1]);

  // A colleague starts with no access, then opens the app without its source.
  const colleague = await invite("camille");
  const other = await agent(colleague);
  assert.match((await other("get_app", { slug: "repas" })).error, /^NOT_FOUND/);
  assert.deepEqual(await call("share_app", { slug: "repas", organization: true }), { slug: "repas", organization: true });
  const seen = await other("get_app", { slug: "repas" });
  assert.deepEqual([seen.role, seen.source, seen.members, seen.revisions], ["viewer", undefined, [], []]);
  for (const [name, input] of [
    ["read_files", {}], ["update_app", { remove: ["web/app.js"] }], ["publish_update", { revisionId: first.revisionId }],
    ["rollback_app", { revisionId: created.revisionId }], ["share_app", { organization: false }], ["read_data", { table: "choices" }],
  ] as const) assert.match((await other(name, { slug: "repas", ...input })).error, /^forbidden|^FORBIDDEN|^NOT_FOUND/, name);
  const promotion = { email: "Camille@milk.example", role: "editor" };
  assert.match((await call("share_app", { slug: "repas", organization: false, member: promotion })).error, /either/);
  assert.equal((await other("get_app", { slug: "repas" })).role, "viewer");
  await call("share_app", { slug: "repas", organization: false });
  assert.deepEqual(await call("share_app", { slug: "repas", member: promotion }), { slug: "repas", member: promotion });
  const proposal = await other("update_app", { slug: "repas", remove: ["web/app.js"] });
  assert.match(proposal.previewUrl, /preview/);
  assert.match((await other("publish_update", { slug: "repas", revisionId: proposal.revisionId })).error, /^FORBIDDEN/);
  // An editor reads what is live or proposed. Earlier source stays with the owner.
  assert.match(await other("read_files", { slug: "repas", revisionId: proposal.revisionId }), /index\.html/);
  assert.match(await call("read_files", { slug: "repas", revisionId: created.revisionId }), /dot\.png/);
  for (const revisionId of [created.revisionId, first.revisionId]) {
    assert.match((await other("read_files", { slug: "repas", revisionId })).error, /^NOT_FOUND/);
    assert.match((await other("update_app", { slug: "repas", basedOn: revisionId, remove: ["web/index.html"] })).error, /^NOT_FOUND/);
  }
  await call("share_app", { slug: "repas", member: { email: "camille@milk.example", role: "none" } });
  assert.match((await other("read_files", { slug: "repas" })).error, /^NOT_FOUND/);
  assert.match((await call("share_app", { slug: "repas", member: { email: "camille@milk.example", role: "none" } })).error,
    /no individual access/);
  assert.match((await call("share_app", { slug: "repas", member: { email: "nobody@milk.example", role: "viewer" } })).error, /invite/);

  const restored = await call("rollback_app", { slug: "repas", revisionId: created.revisionId });
  assert.equal(restored.version, 3);

  // A token stays in its organization, including for revisions it could name.
  await owner.request("organizations", "POST", { name: "Atelier" });
  const elsewhere = await agent(owner);
  assert.deepEqual((await elsewhere("list_apps")).apps, []);
  for (const [name, input] of [
    ["read_files", { revisionId: second.revisionId }], ["rollback_app", { revisionId: second.revisionId }], ["get_app", {}],
  ] as const) assert.match((await elsewhere(name, { slug: "repas", ...input })).error, /^NOT_FOUND/);
  assert.equal((await call("get_app", { slug: "repas" })).version, 3);
});

const encode = (value: string) => Buffer.from(value).toString("base64");
const token = "q7-opaque_Token-without-a-known-prefix-0123";
const build = (...files: [string, string][]) => {
  const { touched: _, ...project } = change({ source: {}, assets: {} },
    { files: files.map(([path, content]) => ({ path, content })) });
  review(project, "demo", token);
  return project;
};

test("explains project mistakes and keeps compiled files out of the source", () => {
  const manifest = "app: demo\nfrontend: web\n";
  const index: [string, string] = ["web/index.html", "<p>ok"];
  for (const [files, problem] of [
    [[["milk.yaml", "app: other\nfrontend: web\n"], index], /must declare app: demo/],
    [[["milk.yaml", manifest + "service: {}"], index], /milk\.yaml is invalid.*service/],
    [[["milk.yaml", "app: [demo"], index], /^milk\.yaml: /],
    [[["milk.yaml", manifest]], /Missing web\/index\.html/],
    [[["milk.yaml", manifest + "design: DESIGN.md\n"], index], /DESIGN\.md, which is missing/],
    [[["milk.yaml", manifest + "services: { database: { schema: db.yaml } }"], index,
      ["db.yaml", "tables: { notes: { visibility: team, columns: { id: text } } }"]], /db\.yaml is invalid\. tables\.notes\.columns\.id/],
    [[["milk.yaml", manifest], index, ["web/app.js", "const password = \"hunter-2-hunter\""]], /web\/app\.js looks like/],
    [[["milk.yaml", manifest], index, ["web/app.js", `call("${token}")`]], /contains the Milk token of this connection/],
    [[["milk.yaml", manifest], index, [token + ".md", "x"]], /contains the Milk token of this connection/],
    [[["milk.yaml", manifest + "services: { database: { schema: db.yaml } }"], index,
      ["db.yaml", "tables: { cards: { visibility: team, columns: { title: text, order: number } } }"]], /reserved name order/],
    [[["milk.yaml", manifest], index, ["web/.hidden.js", "x"]], /^web\/\.hidden\.js has a name/],
    [[["milk.yaml", manifest], index, ["./web/index.html", "x"]], /^web\/index\.html is sent twice/],
    [[["milk.yaml", manifest], index, ["web/a.png", "iVBORw0KGgo="]], /^web\/a\.png is a binary format/],
    [[["milk.yaml", "app: demo\nfrontend: dist\nservices: { database: { schema: db.yaml } }"], ["package.json", "{}"],
      ["db.yaml", "tables: { notes: { visibility: team, columns: { body: text } } }"], ["dist/index.html", "x"]], /Include the editable/],
    [[["milk.yaml", "app: demo\nfrontend: dist"], ["dist/index.html", "x"]], /Include the editable sources/],
  ] as [[string, string][], RegExp][]) assert.throws(() => build(...files), { message: problem });

  const app = build(["milk.yaml", "app: demo\nfrontend: dist"], ["src/main.ts", "1"], ["dist/index.html", "a"], ["dist/app.js", "1"]);
  assert.deepEqual(Object.keys(app.source), ["milk.yaml", "src/main.ts"]);
  assert.deepEqual(Object.keys(app.assets), ["index.html", "app.js"]);
  const base = { ...app, frontend: app.manifest.frontend };
  assert.throws(() => change(base, { files: [{ path: "src/main.ts", content: "2" }] }), { code: "BUILD_REQUIRED" });
  const next = change(base, { files: [{ path: "src/main.ts", content: "2" }, { path: "dist/app.js", content: "2" }] });
  assert.deepEqual([next.source["src/main.ts"], next.assets["app.js"], next.assets["index.html"]], [encode("2"), encode("2"), encode("a")]);
  assert.ok(!Object.keys(next.source).some(path => path.startsWith("dist/")));

  assert.throws(() => build(["milk.yaml", "app: demo\nfrontend: web/dist"], ["web/dist/index.html", "x"]), /Include the editable/);
  const nested = build(["milk.yaml", "app: demo\nfrontend: web/dist"], ["web/src/main.js", "1"], ["web/dist/index.html", "x"]);
  assert.throws(() => change({ ...nested, frontend: "web/dist" }, { files: [{ path: "web/src/main.js", content: "2" }] }),
    { code: "BUILD_REQUIRED" });

  // Media kept only as a served asset survives an unrelated edit.
  const video = Buffer.from([0, 255, 1]).toString("base64");
  const plain = change({ source: {}, assets: {} }, { files: [
    { path: "milk.yaml", content: manifest }, { path: index[0], content: index[1] },
    { path: "web/guide.pdf", content: video, encoding: "base64" }, { path: "web/clip.mp4", content: video, encoding: "base64" },
  ] });
  assert.deepEqual(Object.keys(plain.source), ["milk.yaml", "web/index.html"]);
  assert.throws(() => change({ ...plain, frontend: "web" }, { edits: [{ path: "web/clip.mp4", find: "\0", replace: "" }] }),
    { message: /binary/ });
  const edited = change({ ...plain, frontend: "web" }, { edits: [{ path: "web/index.html", find: "ok", replace: "oui" }] });
  assert.deepEqual([edited.assets["clip.mp4"], edited.assets["guide.pdf"]], [video, video]);
  assert.ok(!Object.hasOwn(edited.source, "web/clip.mp4"));
  const moved = [{ path: "milk.yaml", content: "app: demo\nfrontend: site\n" }, { path: "site/index.html", content: "x" }];
  assert.throws(() => change({ ...plain, frontend: "web" }, { files: moved, remove: ["web/index.html"] }), /web\/guide\.pdf is only stored/);
  // The source stays authoritative when a direct deployment served something else.
  const uneven = { ...plain, frontend: "web", assets: { ...plain.assets, "index.html": encode("served") } };
  assert.equal(change(uneven, { files: [{ path: "README.md", content: "x" }] }).source["web/index.html"], encode("<p>ok"));
  for (const find of ["absent", "<"]) {
    const twice = change({ ...plain, frontend: "web" }, { files: [{ path: "web/index.html", content: "<<" }] });
    assert.throws(() => change({ ...twice, frontend: "web" }, { edits: [{ path: "web/index.html", find, replace: "" }] }),
      { code: "EDIT_MISMATCH" });
  }
});

test("check, draft with blockers, fix, publish and safely replace a live version", async t => {
  const { app, agent, owner, invite, pool, authorization } = await setup(t);
  const call = await agent(owner);
  const slug = "preflight";
  const files = [
    { path: "web/index.html", content: '<script src="/sdk.js"></script>\n<script type="module" src="./app.js"></script>' },
    { path: "web/app.js", content: "const n = ;" },
    { path: "milk/schema.yaml", content: "tables: {notes: {visibility: team, columns: {body: text}}}" },
  ];
  const checked = await call("check_app", { slug, files });
  assert.equal(checked.canPublish, false);
  assert.equal(checked.diagnostics[0].file, "web/app.js");
  assert.match((await call("create_app", { slug, files, mode: "publish" })).error, /^CHECKS_FAILED: web\/app\.js:1 \[JS_SYNTAX\]/);
  assert.deepEqual((await call("list_apps")).apps, []);
  const draft = await call("create_app", { slug, files });
  assert.deepEqual([draft.preview, draft.version], [true, 0]);
  assert.equal(draft.url, origin + "/apps/" + slug + "/preview/" + draft.revisionId);
  assert.deepEqual(draft.diagnostics, checked.diagnostics);
  assert.equal((await call("list_apps")).apps[0].draftCount, 1);
  const legacy = () => app.request(origin + "/api/apps", { headers: { authorization } });
  assert.deepEqual(await (await legacy()).json(), { apps: [] });
  const info = await pool.query("select db_schema,has_cover from milk.revisions where id=$1", [draft.revisionId]);
  assert.equal(info.rows[0].db_schema.tables.notes.columns.body, "text");
  assert.equal(info.rows[0].has_cover, false);
  const initial = await call("get_app", { slug });
  assert.equal(initial.liveRevisionId, null);
  assert.equal(initial.database, "ready");
  assert.equal(initial.checks[0].diagnostics[0].code, "JS_SYNTAX");
  const frame = await owner.request("apps/" + slug + "/frame", "POST", { revisionId: draft.revisionId });
  assert.match(frame.url, /\/_milk\//);
  const previewWrite = await owner.request("apps/" + slug + "/runtime", "POST", {
    revisionId: draft.revisionId,
    request: { id: "1", op: "db.query", args: { table: "notes", action: "insert", values: { body: "test" } } },
  });
  assert.equal(previewWrite.data[0].body, "test");
  assert.equal((await pool.query("select from milk.activations")).rowCount, 0);
  assert.equal((await pool.query("select from milk.environments where environment='production'")).rowCount, 0);
  assert.match((await call("publish_update", { slug, revisionId: draft.revisionId })).error, /^CHECKS_FAILED/);
  await owner.request("apps/" + slug + "/audience", "PUT", { organization: true }, 409);
  const member = await invite("artist");
  const other = await agent(member);
  await owner.request("apps/" + slug + "/members/" + member.id, "PUT", { role: "viewer" }, 409);
  await owner.request("apps/" + slug + "/members/" + member.id, "PUT", { role: "editor" });
  const corrected = [{ path: "web/app.js", content: 'await milk.from("notes").select()' }];
  const input = { slug, files: corrected, mode: "publish", expectedVersion: 0 };
  assert.match((await other("update_app", input)).error, /^FORBIDDEN/);
  const fixed = await other("update_app", { slug, files: corrected });
  assert.deepEqual(fixed.diagnostics, []);
  assert.equal((await other("list_apps")).apps[0].draftCount, 2);
  assert.equal((await other("list_apps")).apps[0].url, origin + "/studio/" + slug);
  const choice = await other("get_app", { slug });
  assert.equal(choice.selectionRequired, true);
  assert.equal(choice.revisionId, undefined);
  assert.deepEqual(choice.drafts.map((d: { revisionId: string }) => d.revisionId).sort(), [draft.revisionId, fixed.revisionId].sort());
  assert.match((await call("read_files", { slug })).error, /^AMBIGUOUS_DRAFT/);
  assert.match((await call("read_data", { slug, table: "notes" })).error, /^AMBIGUOUS_DRAFT/);
  assert.match((await call("update_app", input)).error, /^AMBIGUOUS_DRAFT/);
  assert.match((await other("update_app", { slug, files: corrected })).error, /^AMBIGUOUS_DRAFT/);
  const target = await call("get_app", { slug, revisionId: draft.revisionId });
  assert.equal(target.review.canPublish, false);
  assert.equal(target.review.otherDrafts, 1);
  assert.equal(target.revisionId, draft.revisionId);
  assert.equal(target.url, draft.url);
  assert.equal((await other("get_app", { slug, revisionId: fixed.revisionId })).review.canPublish, true);
  assert.equal((await call("read_data", { slug, table: "notes", revisionId: draft.revisionId })).rows[0].body, "test");
  assert.deepEqual((await call("read_data", { slug, table: "notes", revisionId: fixed.revisionId })).rows, []);
  const fromA = await call("update_app", { slug, basedOn: draft.revisionId,
    files: [{ path: "web/extra.js", content: "document.title = 'From A'" }] });
  assert.equal(fromA.diagnostics[0].code, "JS_SYNTAX");
  await owner.request("apps/" + slug + "/discard/" + fromA.revisionId, "POST", { version: 0 });
  assert.match((await call("get_app", { slug, revisionId: fromA.revisionId })).error, /^NOT_FOUND/);
  assert.equal((await owner.request("apps/" + slug + "/checkout")).revisionId, fixed.revisionId);
  const live = await call("publish_update", { slug, revisionId: fixed.revisionId });
  assert.equal(live.version, 1);
  assert.equal((await call("list_apps")).apps[0].draftCount, undefined);
  const released = await (await legacy()).json() as { apps: { slug: string; version: number }[] };
  assert.equal(released.apps[0].version, 1);
  assert.ok(!("draftCount" in released.apps[0]));
  assert.deepEqual((await call("read_data", { slug, table: "notes" })).rows, []);
  assert.match((await call("update_app", input)).error, /^VERSION_CONFLICT/);
  assert.match((await call("update_app", { slug, files: corrected, mode: "publish" })).error, /^VERSION_CONFLICT/);
  const results = await Promise.all([1, 2].map(() => call("update_app", { ...input, expectedVersion: 1 })));
  assert.equal(results.filter(r => r.version === 2).length, 1);
  assert.equal(results.filter(r => /^VERSION_CONFLICT/.test(r.error)).length, 1);
  assert.equal((await pool.query("select from milk.activations")).rowCount, 2);
  assert.equal((await call("rollback_app", { slug, revisionId: fixed.revisionId })).version, 3);
  await owner.request("apps/" + slug + "/members/" + member.id, "PUT", { role: "viewer" });
  await member.request("apps/" + slug + "/checks", "GET", undefined, 403);
});

test("get_app exposes advisory results for an exact draft without supplying a dispatch stamp or sample", async t => {
  const { owner, agent } = await setup(t);
  const call = await agent(owner);
  const slug = "daily-report";
  const manifest = { app: slug, frontend: "web", services: { database: { schema: "milk/schema.yaml" }, jobs: {
    daily: { cron: "0 6 * * *", action: { type: "script", code: "return { total: 45 };", table: "history" } },
  } } };
  const files = [
    { path: "web/index.html", content: "<h1>Daily</h1>" },
    { path: "milk.yaml", content: JSON.stringify(manifest) },
    { path: "milk/schema.yaml", content: "tables: {history: {visibility: report, columns: {total: number}}}" },
  ];
  const draft = await call("create_app", { slug, files, mode: "draft" });
  assert.equal(draft.preview, true);
  const revisionId = draft.revisionId;
  const inspect = () => call("get_app", { slug, revisionId });
  const before = await inspect();
  assert.deepEqual(before.jobTests.tests, [{ name: "daily", status: "untested" }]);
  assert.equal(before.jobsUrl, origin + "/studio/" + slug + "?revision=" + revisionId + "#taches");
  const path = "apps/" + slug + "/job-tests/" + revisionId;
  const [{ stamp }] = (await owner.request(path)).tests;
  const taken = await owner.request(path + "/daily", "POST", { stamp, version: 0, confirm: true });
  assert.deepEqual(taken.sample, [{ name: "total", value: 45 }]);
  const after = await inspect();
  assert.equal(after.review.canPublish, true);
  assert.equal(after.jobTests.tests[0].status, "passed");
  assert.deepEqual(after.jobTests.tests[0].result, { ok: true, rows: 1, columns: ["total"] });
  assert.doesNotMatch(JSON.stringify(after.jobTests), /"stamp"|"sample"|"target"/);
  assert.deepEqual(after.recentRuns, []);
  assert.equal(after.jobHealth, undefined);
  assert.equal((await call("publish_update", { slug, revisionId })).version, 1);
  const published = await inspect();
  assert.deepEqual(published.jobHealth.sources, [{ name: "daily", expected: true, status: "pending",
    lastScheduled: null, lastSuccessAt: null }]);
});

test("agents can discover the team catalog before creation, declare an action, inspect app grants and fix mistakes", async t => {
  const { owner, agent } = await setup(t);
  const call = await agent(owner);
  const name = "commandes";
  const key = "service-credential-example-only";
  const definition = { kind: "http", origin: "https://provider.example", auth: "x-api-key",
    actions: [{ name, title: "Commandes", method: "GET", path: "/v1/orders", fields: ["page"] }] };
  await owner.request("integrations", "POST", { label: "Boutique", key, definition });
  const result = await call("list_integrations");
  assert.equal(result.providers.find((item: { id: string }) => item.id === "http").available, 1);
  assert.equal(result.actions[0].name, name);
  assert.deepEqual(result.actions[0].fields, ["page"]);
  assert.equal(result.management, undefined);
  const slug = "order-book";
  const files = [
    { path: "web/index.html", content: '<script src="/sdk.js"></script><script type="module" src="./app.js"></script>' },
    { path: "web/app.js", content: 'await milk.api.call("commandes", {page: 1})' },
  ];
  const checked = await call("check_app", { slug, files });
  assert.equal(checked.canPublish, false);
  assert.equal(checked.diagnostics[0].code, "UNDECLARED_API");
  files[1].content = 'await milk.env.get("API_KEY")';
  assert.equal((await call("check_app", { slug, files })).diagnostics[0].code, "SECRET_ACCESS");
  files[1].content = 'await milk.api.call("commandes", {page: 1})';
  files.push({ path: "milk.yaml", content: "app: order-book\nfrontend: web\nservices: {api: [commandes]}" },
    { path: "milk/fixtures.json", content: JSON.stringify({ $api: { commandes: [] } }) });
  const preflight = await call("check_app", { slug, files });
  assert.equal(preflight.codeValid, true);
  assert.equal(preflight.canPublish, false);
  assert.equal(preflight.actions[0].status, "denied");
  const draft = await call("create_app", { slug, mode: "draft", files });
  assert.equal(draft.preview, true);
  await owner.request("apps/" + slug + "/variables/SITE_TITLE", "PUT", { value: "Sample public value" });
  const state = await call("get_app", { slug });
  assert.deepEqual(state.config.variables, [{ name: "SITE_TITLE", preview: false }]);
  assert.deepEqual(state.config.requested, [name]);
  assert.equal(state.config.actions[0].authorized, false);
  assert.equal(state.config.integrations, undefined);
  for (const hidden of [key, definition.origin, "Sample public value"]) {
    assert.ok(!JSON.stringify([result, state, draft]).includes(hidden));
  }
});

test("agents can discover granted app signatures and check a project without running or approving an exchange", async t => {
  const { owner, agent } = await setup(t);
  const call = await agent(owner);
  const initial = await call("create_app", { slug: "menus", mode: "publish", files: [
    { path: "web/index.html", content: page }, { path: "milk/schema.yaml", content: schema },
    { path: "milk.yaml", content: JSON.stringify({ app: "menus", frontend: "web", services: {
      database: { schema: "milk/schema.yaml" }, exports: {
        number: { type: "metric", table: "choices", aggregate: "count", where: { place: "synthetic" } },
      },
    } }) },
  ] });
  assert.equal(initial.version, 1);
  const slug = "stats";
  const draft = await call("create_app", { slug, files: [{ path: "web/index.html", content: page }] });
  assert.equal(draft.preview, true);
  const { project, offers } = await call("list_exchanges", { slug });
  assert.deepEqual(offers, []);
  const path = "apps/menus/exchanges";
  const permission = { version: 1, revisionId: initial.revisionId, operation: "number", interactive: true, scheduled: false,
    target: { id: project.id, ownerId: project.ownerId } };
  await owner.request(path, "PUT", permission);
  const received = await call("list_exchanges", { slug });
  assert.equal(received.offers.length, 1);
  assert.ok(!JSON.stringify(received).includes("synthetic"));
  assert.equal(received.grants, undefined);
  const definition = received.offers[0].definition;
  const check = (operation: object) => call("check_app", { slug, files: [
    { path: "web/index.html", content: page + '<script type="module">await milk.apps.call("available")</script>' },
    { path: "milk.yaml", content: JSON.stringify({ app: slug, frontend: "web", services: { imports: { available: operation } } }) },
  ] });
  const result = await check(definition);
  assert.equal(result.canPublish, true);
  assert.deepEqual(result.exchanges, [{ name: "available", status: "ready" }]);
  const changed = await check({ ...definition, scheduled: true });
  assert.equal(changed.canPublish, false);
  assert.equal(changed.exchanges[0].status, "changed");
  const live = await owner.request(path);
  assert.deepEqual(live.events, []);
  await owner.request(path, "PUT", { ...permission, revision: live.grants[0].revision, interactive: false });
  const revoked = await check(definition);
  assert.equal(revoked.codeValid, true);
  assert.equal(revoked.canPublish, false);
  assert.equal(revoked.exchanges[0].status, "missing");
});
