import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { test, type TestContext } from "node:test";
import { Client } from "undici";
import { externalApi } from "../../apps/server/src/integrations/http.js";
import { fingerprint } from "../../apps/server/src/integrations/contracts.js";
import { runDue } from "../../apps/server/src/jobs/runner.js";
import { ServiceError } from "../../apps/server/src/services/common.js";
import { IntegrationSchema, mcpFields, type ApiCall, type HttpIntegration, type JobTests } from "../../packages/core/src/index.js";
import { signature } from "../../packages/core/src/actions.js";
import { snapshotIssue } from "../../packages/core/src/api-snapshot.js";
import { fixture, project, random } from "./fixture.js";

const op: HttpIntegration["actions"][number] = {
  name: "insights", title: "Metrics", method: "POST", path: "/v2/rpc", fields: [...mcpFields],
  execution: "scheduled", mcpTool: "read_metrics",
};
const def: HttpIntegration = { kind: "http", origin: "https://metrics.example", auth: "x-api-key", accept: "mcp", actions: [op] };
const input = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_metrics", arguments: { from: "{{yesterday}}" } } };
const output = { jsonrpc: "2.0", id: 1, result: { structuredContent: { count: 42 } } };
const key = random();
type Seen = { path: string; headers: IncomingHttpHeaders; rpc: Record<string, unknown> };

// Keep the real HTTP parser, per-client lifetime and hanging SSE bodies.
// The injected connection factory routes only to this loopback fixture.
async function provider(t: TestContext) {
  const state = { seen: [] as Seen[], mode: "sse", onReady: async () => {} };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const rpc = JSON.parse(Buffer.concat(chunks).toString());
    const { mode } = state;
    state.seen.push({ path: req.method + " " + req.url, headers: req.headers, rpc });
    const send = (body: object, stream: boolean) => {
      if (!stream) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      res.write("id: offset-0\ndata:\n\n");
      res.write('data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n');
      res.write('data: {"jsonrpc":"2.0","id":"other","result":{}}\n\n');
      res.write("data: " + JSON.stringify(body) + "\r\n\r\n");
    };
    if (rpc.method === "initialize") {
      if (mode === "redirect") return res.writeHead(307, { location: "/next" }).end();
      if (mode !== "stateless") res.setHeader("Mcp-Session-Id", mode === "bad id" ? "bad id" : "session-" + state.seen.length);
      res.setHeader("set-cookie", "visitor=ignored");
      return send({ jsonrpc: "2.0", id: mode === "wrong init" ? 99 : rpc.id, result: {
        protocolVersion: mode === "version" ? "future" : "2025-06-18", capabilities: mode === "no tools" ? {} : { tools: {} },
        serverInfo: { name: "fixture", version: "1" },
      } }, mode === "stateless");
    }
    if (rpc.method === "notifications/initialized") {
      await state.onReady();
      if (mode === "changed") res.setHeader("Mcp-Session-Id", "other");
      return res.writeHead(mode === "refused" ? 403 : 202).end();
    }
    if (mode === "expired") return res.writeHead(404).end();
    if (mode === "disconnect") return req.socket.destroy();
    if (mode === "large") return send({ ...output, result: { text: "x".repeat(1024 * 1024) } }, true);
    if (mode === "echo" || mode === "key") return send({ ...output,
      result: { text: mode === "echo" ? req.headers["mcp-session-id"] : key } }, false);
    if (mode === "rpc error") return send({ jsonrpc: "2.0", id: rpc.id, error: { code: -32602, message: "private" } }, true);
    return send({ ...output, id: mode === "wrong tool" ? "1" : rpc.id }, mode === "sse");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const socket = server.address();
  assert.ok(socket && typeof socket === "object");
  const call = externalApi(url => {
    assert.equal(url.origin, def.origin);
    return new Client("http://127.0.0.1:" + socket.port);
  });
  return { state, call };
}

test("MCP job definitions pin the endpoint, method, execution policy, envelope and selected tool", async () => {
  assert.ok(IntegrationSchema.safeParse(def).success);
  for (const change of [{ mcpTool: undefined }, { method: "GET" }, { execution: "both" }, { execution: undefined },
    { fields: [...mcpFields, "headers"] }, { dynamic: true, path: "/", fields: [] }]) {
    assert.ok(!IntegrationSchema.safeParse({ ...def, actions: [{ ...op, ...change }] }).success);
  }
  assert.ok(!IntegrationSchema.safeParse({ ...def, accept: "json-sse" }).success);
  assert.ok(!IntegrationSchema.safeParse({ ...def, headers: { accept: "*" } }).success);
  assert.notEqual(fingerprint(def, op.name), fingerprint({ ...def, actions: [{ ...op, mcpTool: "other" }] }, op.name));
  assert.notEqual(fingerprint(def, op.name), fingerprint({ ...def, accept: "json-sse",
    actions: [{ ...op, mcpTool: undefined }] }, op.name));
  const call = externalApi(() => assert.fail("must reject before connection"));
  const invalid: ApiCall["input"][] = [{ method: "initialize" }, { id: null }, { params: { name: "other" } },
    { params: { name: op.mcpTool!, headers: {} } }, { headers: {} }, { params: { name: op.mcpTool!, arguments: [] } }];
  for (const change of invalid) {
    const bad = { ...input, ...change };
    assert.ok(snapshotIssue({ api: op.name, method: "POST", input: bad }, signature(def, op)));
    await assert.rejects(call(def, op, key, bad), /API_INPUT/);
  }
});

test("MCP sessions negotiate on one origin, correlate JSON and open SSE, and never reuse a session", async t => {
  const { call, state } = await provider(t);
  let rechecked = false;
  assert.deepEqual(await call(def, op, key, input, async () => {
    assert.equal(state.seen.length, 2);
    rechecked = true;
  }), output);
  assert.ok(rechecked);
  state.mode = "stateless";
  assert.deepEqual(await call(def, op, key, { ...input, id: "1" }), { ...output, id: "1" });
  assert.equal(state.seen.length, 6);
  for (const [i, { headers, path, rpc }] of state.seen.entries()) {
    const phase = i % 3;
    assert.equal(path, "POST /v2/rpc");
    assert.equal(headers.cookie, undefined);
    assert.equal(headers["x-api-key"], key);
    assert.equal(headers.accept, "application/json, text/event-stream");
    assert.equal(headers["mcp-protocol-version"], phase ? "2025-06-18" : undefined);
    assert.equal(headers["mcp-session-id"], phase && i < 3 ? "session-1" : undefined);
    assert.equal(rpc.method, ["initialize", "notifications/initialized", "tools/call"][phase]);
    if (phase === 0) assert.notEqual(rpc.id, i < 3 ? 1 : "1");
    if (phase === 1) assert.deepEqual(rpc, { jsonrpc: "2.0", method: "notifications/initialized" });
    if (phase === 2) assert.deepEqual(rpc, { ...input, id: i < 3 ? 1 : "1" });
  }
});

test("malformed MCP sessions fail closed and neither interrupted nor expired tool calls are replayed", async t => {
  const { call, state } = await provider(t);
  for (const [mode, sent, code] of [
    ["redirect", 1, "API_UPSTREAM"], ["bad id", 1, "API_FORMAT"], ["wrong init", 1, "API_FORMAT"],
    ["version", 1, "API_FORMAT"], ["no tools", 1, "API_FORMAT"], ["changed", 2, "API_FORMAT"],
    ["refused", 2, "API_ACCESS"], ["wrong tool", 3, "API_FORMAT"], ["large", 3, "API_TOO_LARGE"],
    ["echo", 3, "API_FORMAT"], ["key", 3, "API_FORMAT"], ["expired", 3, "API_HTTP_404"],
    ["disconnect", 3, "API_UPSTREAM"],
  ] as const) {
    state.mode = mode;
    state.seen.length = 0;
    await assert.rejects(call(def, op, key, input), (e: unknown) => e instanceof ServiceError && e.message === code, mode);
    assert.equal(state.seen.length, sent, mode);
  }
});

test("a draft test, live cron, lost grant and changed MCP contract share the reviewed tool and POST lease", async t => {
  const { call, state } = await provider(t);
  const { owner: { request }, pool, jobContext, app } = await fixture(t, { externalApi: call });
  await request("integrations", "POST", { label: "Metrics", key, definition: def });
  const pkg = project("stats");
  const action = { type: "api_snapshot", table: "history", api: op.name, method: "POST",
    input, fields: { total: "result.structuredContent.count" } };
  const manifest = { ...pkg.manifest, services: { ...pkg.manifest.services, api: [op.name],
    jobs: { collect: { cron: "0 * * * *", action } } } };
  const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString("base64");
  const { revisionId } = await request("deploy", "POST", { ...pkg, manifest, mode: "draft", source: {
    ...pkg.source, "milk.yaml": encode(manifest),
    "schema.yaml": encode({ tables: { history: { visibility: "report", columns: { total: "number" } } } }),
  } });
  const catalog = async () => (await request("integrations")).management;
  const grant = async (allow: string[]) => {
    const { apps, integrations: [item] } = await catalog();
    await request("integrations/" + item.id + "/apps/stats", "PUT", { revision: item.revision, appId: apps[0].id, allow });
  };
  await grant([op.name]);
  const { token } = await request("tokens", "POST", { name: "Owner" });
  const config = async (headers = {}) => (await (await app.request("https://milk.example/api/apps/stats/config", {
    headers: { authorization: "Bearer " + token, ...headers },
  })).json()).actions[0];
  assert.equal((await config()).mcpTool, undefined);
  assert.equal((await config({ "X-Milk-Mcp-Tools": "1" })).mcpTool, op.mcpTool);
  const path = "apps/stats/job-tests/" + revisionId;
  const { version, tests: [{ stamp }] }: JobTests = await request(path);
  const confirm = { version, stamp, confirm: true };
  await request(path + "/collect", "POST", confirm, 400);
  assert.equal(state.seen.length, 0);
  assert.equal((await request(path + "/collect", "POST", { ...confirm, confirmPost: true })).test.status, "passed");
  assert.equal((await pool.query("select from milk.job_runs")).rowCount, 0);
  const approval = await request("revisions/" + revisionId + "/promote", "POST", { version },
    200, { "X-Milk-Schedules": "auto" });
  assert.deepEqual(approval.schedules, [{ name: "collect", enabled: false, nextRun: null, reason: "confirm_post" }]);
  const toggle = () => request("apps/stats/jobs/collect", "PATCH", { enabled: true, version: 1 });
  await toggle();
  let slot = 0;
  const tick = async () => {
    // Distinct reservations less than one minute late, avoiding catch-up
    // coalescing of multiple delayed ticks into the current hour.
    await pool.query("update milk.jobs set next_run=now()-$1*interval '1 second'", [++slot * 10]);
    return runDue(pool, jobContext);
  };
  assert.equal((await tick())?.rows, 1);
  assert.equal(await runDue(pool, jobContext), undefined);
  state.mode = "rpc error";
  assert.equal((await tick())?.error, "JOB_RPC");
  state.mode = "disconnect";
  assert.equal((await tick())?.error, "JOB_OUTCOME_UNKNOWN");
  assert.equal(await runDue(pool, jobContext), undefined);
  state.mode = "sse";
  state.onReady = () => grant([]);
  assert.equal((await tick())?.error, "JOB_ACCESS");
  assert.equal(state.seen.at(-1)?.rpc.method, "notifications/initialized");
  assert.equal(state.seen.filter(entry => entry.rpc.method === "tools/call").length, 4);
  assert.deepEqual((await request("apps/stats/data/history?limit=100")).rows.map((row: { total: number }) => row.total), [42]);
  assert.doesNotMatch(JSON.stringify(await request("apps/stats/jobs")), /session-|private/);
  await grant([op.name]);
  const [item] = (await catalog()).integrations;
  await request("integrations/" + item.id, "PUT", { revision: item.revision,
    definition: { ...def, actions: [{ ...op, mcpTool: "another_tool" }] } });
  assert.deepEqual((await catalog()).integrations[0].grants, []);
  await grant([op.name]);
  const denied = await request("apps/stats/jobs/collect", "PATCH", { enabled: true, version: 1 }, 409);
  assert.equal(denied.error.code, "API_NOT_CONNECTED");
});
