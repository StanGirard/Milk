import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { Client } from "undici";
import { mcp } from "../../apps/server/src/connections/mcp.js";

const url = "https://synthetic.example/mcp";
type Rpc = { id?: number; method: string };

// A provider whose replies the test writes, chunk by chunk.
async function upstream(t: TestContext, reply: (rpc: Rpc) => Iterable<string> | AsyncIterable<string>) {
  const ended: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === "DELETE") {
      ended.push(String(req.headers["mcp-session-id"]));
      res.writeHead(200).end();
      server.emit("ended");
      return;
    }
    const rpc: Rpc = JSON.parse(Buffer.concat(await req.toArray()).toString());
    if (rpc.id === undefined) return void res.writeHead(202).end();
    res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "demo-session" });
    Readable.from(reply(rpc)).pipe(res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { ended, server, open: () => new Client("http://127.0.0.1:" + address.port) };
}

const event = (message: object) => `data: ${JSON.stringify({ jsonrpc: "2.0", ...message })}\n\n`;
const initialized = { protocolVersion: "2025-06-18" };

test("a provider request sent before the reply is not mistaken for it", async t => {
  const { open } = await upstream(t, ({ id, method }) => [
    event({ id: "server-1", method: "ping" }),
    event({ id, result: method === "initialize" ? initialized : { tools: [] } }),
  ]);
  assert.deepEqual(await mcp(open, url), { tools: [] });
});

test("the provider's session ends with the call that opened it", async t => {
  const { open, ended, server } = await upstream(t, ({ id, method }) => [
    event({ id, result: method === "initialize" ? initialized : { tools: [] } }),
  ]);
  const closed = once(server, "ended", { signal: AbortSignal.timeout(5000) });
  await mcp(open, url);
  await closed;
  assert.deepEqual(ended, ["demo-session"]);
});

test("a long line dripped by a provider is not rescanned for every chunk", async t => {
  const { open } = await upstream(t, async function* ({ id, method }) {
    if (method === "initialize") return yield event({ id, result: initialized });
    yield ":" + "x".repeat(1_900_000);
    for (let i = 0; i < 1500; i++) {
      await new Promise(resolve => setTimeout(resolve, 1));
      yield "x";
    }
    yield "\n" + event({ id, result: { tools: [] } });
  });
  const before = process.cpuUsage();
  await mcp(open, url);
  const { user, system } = process.cpuUsage(before);
  assert.ok(user + system < 1_000_000, `used ${(user + system) / 1000} ms of CPU`);
});

test("schemas that cost a lot to check count toward the metadata limit", async t => {
  const properties = Object.fromEntries(Array.from({ length: 600 }, (_, i) => ["k" + i, { type: "null" }]));
  const tools = Array.from({ length: 40 }, (_, i) => ({
    name: "tool" + i, inputSchema: { type: "object", properties },
    // Passes the keyword filter, then fails strict compilation.
    outputSchema: { type: "object", properties: { value: { type: "string", minimum: 1 } } },
  }));
  const { open } = await upstream(t, ({ id, method }) => [
    event({ id, result: method === "initialize" ? initialized : { tools } }),
  ]);
  let last = performance.now();
  let blocked = 0;
  const timer = setInterval(() => {
    blocked = Math.max(blocked, performance.now() - last);
    last = performance.now();
  }, 5);
  t.after(() => clearInterval(timer));
  await assert.rejects(mcp(open, url), { code: "INVALID_RESPONSE" });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(blocked < 1000, `blocked the server for ${Math.round(blocked)} ms`);
});
