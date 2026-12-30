import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { MockAgent, MockClient, type Dispatcher } from "undici";
import { externalApi } from "../../apps/server/src/integrations/http.js";
import { actionContract } from "../../apps/server/src/integrations/manage.js";
import { readResponse } from "../../apps/server/src/integrations/response.js";
import { type HttpIntegration, IntegrationSchema } from "../../packages/core/src/index.js";
import { inspectSnapshot } from "../../packages/core/src/api-snapshot.js";

const definition: HttpIntegration = { kind: "http", origin: "https://reports.example", auth: "x-api-key",
  actions: [{ name: "tools", title: "Stats", method: "POST", path: "/rpc", execution: "scheduled",
    fields: ["id", "jsonrpc", "method", "params"] }] };
const stream = { ...definition, accept: "json-sse" } as const;
const request = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "metrics" } };
const headers = { "content-type": "text/event-stream; charset=utf-8" };
const success = { jsonrpc: "2.0", id: 1, result: { structuredContent: { count: 182 } } };

test("the server selects the job deadline even for a shared POST and never retries on timeout", async t => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(() => agent.close());
  const budgets: number[] = [];
  t.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
    budgets.push(milliseconds);
    return new AbortController().signal;
  });
  let requests = 0;
  const call = externalApi(url => {
    const client = new MockClient(url.origin, { agent });
    client.intercept({ method: "POST", path: "/rpc" }).reply(() => {
      requests++;
      if (requests === 3) throw new DOMException("Timed out", "TimeoutError");
      return { statusCode: 200, data: success, responseOptions: { headers: { "content-type": "application/json" } } };
    }).persist();
    return client;
  });
  const action = { ...definition.actions[0], execution: "both" as const };
  const shared = { ...definition, actions: [action] };
  await call(shared, action, "synthetic", request);
  await call(shared, action, "synthetic", request, undefined, "scheduled");
  await assert.rejects(call(shared, action, "synthetic", request, undefined, "scheduled"), /API_UPSTREAM/);
  assert.deepEqual(budgets, [9000, 30000, 30000]);
  assert.equal(requests, 3);
});

test("custom API can negotiate JSON plus SSE explicitly without accepting arbitrary headers", async t => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(() => agent.close());
  const key = "synthetic-only";
  let reply = { code: 200, mime: headers["content-type"], body: "data: " + JSON.stringify(success) + "\n\n" };
  let accept = "application/json";
  const call = externalApi(url => {
    const client = new MockClient(url.origin, { agent });
    client.intercept({ method: "POST", path: "/rpc", headers: { accept, "x-api-key": key },
      body: JSON.stringify(request) }).reply(reply.code, reply.body, { headers: { "content-type": reply.mime } });
    return client;
  });
  const action = definition.actions[0];
  assert.ok(IntegrationSchema.safeParse(stream).success);
  assert.ok(!IntegrationSchema.safeParse({ ...definition, accept: "text/plain" }).success);
  assert.notEqual(actionContract(definition, "tools"), actionContract(stream, "tools"));
  await assert.rejects(call(definition, action, key, request), /API_FORMAT/);
  accept = "application/json, text/event-stream";
  assert.deepEqual(await call(stream, action, key, request), success);
  reply = { code: 200, mime: "application/json", body: JSON.stringify(success) };
  assert.deepEqual(await call(stream, action, key, request), success);
  reply.body = JSON.stringify({ ...success, id: "2" });
  await assert.rejects(call(stream, action, key, request), /API_FORMAT/);
  for (const code of [400, 404, 405, 406, 415, 422]) {
    reply.code = code;
    await assert.rejects(call(stream, action, key, request), new RegExp("API_HTTP_" + code));
  }
});

test("an existing dynamic MCP tool call negotiates JSON and SSE without a retry", async t => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(() => agent.close());
  const action = { ...definition.actions[0], dynamic: true as const, path: "/", fields: [] };
  const call = externalApi(url => {
    const client = new MockClient(url.origin, { agent });
    client.intercept({ method: "POST", path: "/mcp",
      headers: { accept: "application/json, text/event-stream", "x-api-key": "synthetic" },
      body: JSON.stringify(request) }).reply(200, "data: " + JSON.stringify(success) + "\n\n", { headers });
    return client;
  });
  assert.deepEqual(await call({ ...definition, actions: [action] }, action, "synthetic", {
    path: "/mcp", body: request,
  }), success);
});

test("SSE handles heartbeats, progress, split UTF-8, multi-line events and the requested RPC id only", async () => {
  function read(chunks: (string | Buffer)[]) {
    const body = Readable.from(chunks.map(part => Buffer.from(part))) as Dispatcher.ResponseData["body"];
    return readResponse(body, "text/event-stream", true, request);
  }
  const bytes = Buffer.from('data: {"jsonrpc":"2.0","id":1,\r\ndata: "result":{"name":"été"}}\r\n\r\n');
  const chunks = [
    ": keep-alive\r", "\n\r\n", 'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n',
    'data: {"jsonrpc":"2.0","id":99,"result":{"wrong":true}}\n\n',
    ...Array.from(bytes, byte => Buffer.from([byte])),
    "data: this stream continues\n\n",
  ];
  assert.deepEqual(await read(chunks), { jsonrpc: "2.0", id: 1, result: { name: "été" } });
  for (const invalid of ["", "data: {}\n\n", "data: ???\n\n", "data: " + JSON.stringify(success)]) {
    await assert.rejects(read([invalid]), /API_FORMAT/);
  }
  await assert.rejects(read(["x".repeat(1024 * 1024 + 1)]), /API_TOO_LARGE/);
  const fields = { count: "result.structuredContent.count" };
  assert.deepEqual(inspectSnapshot(fields, { count: "number" }, success), { values: { count: 182 } });
  for (const invalid of [{ ...success, error: { code: -32600 } }, { ...success, result: { isError: true } }]) {
    assert.deepEqual(inspectSnapshot(fields, { count: "number" }, invalid), { error: "JOB_RPC" });
  }
});
