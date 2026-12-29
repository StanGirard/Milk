import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { subscribe } from "../src/subscribe.js";
import { createPortTransport, MilkError } from "../src/transport.js";

function channel(t: TestContext) {
  const { port1, port2 } = new MessageChannel();
  const transport = createPortTransport({ timeoutMs: 1000 });
  t.after(() => {
    transport.close();
    port2.close();
  });
  return { transport, parent: port2, bind: () => transport.bind(port1) };
}

test("only an exact v1 port disconnect terminates pending and future requests", async (t) => {
  const { transport, parent, bind } = channel(t);
  bind();
  parent.postMessage({ type: "milk:disconnect", v: 2 });
  parent.postMessage({ type: "milk:disconnect", v: 1, extra: true });
  parent.onmessage = ({ data }) =>
    parent.postMessage({ id: data.id, ok: true, data: [] });
  assert.deepEqual(
    await transport.request("db.query", { table: "notes", action: "select" }),
    [],
  );
  parent.onmessage = null;
  const first = transport.request("auth.user", {});
  const second = transport.request("auth.user", {});
  parent.postMessage({ type: "milk:disconnect", v: 1 });
  await Promise.all(
    [first, second].map((call) =>
      assert.rejects(call, { code: "DISCONNECTED" }),
    ),
  );
  await assert.rejects(transport.request("auth.user", {}), {
    code: "DISCONNECTED",
  });
});

test("shared subtrees survive structured cloning but back edges fail", async (t) => {
  const { transport, parent, bind } = channel(t);
  bind();
  const leaf = { value: 7 };
  const branch = { left: leaf, right: [leaf] };
  const shared = [branch, branch, leaf];
  const cycle: unknown[] = [shared];
  cycle.push({ nested: cycle });
  const replies = [shared, cycle];
  parent.onmessage = ({ data }) =>
    parent.postMessage({ id: data.id, ok: true, data: replies.shift() });
  const read = () =>
    transport.request("db.query", { table: "notes", action: "select" });
  assert.deepEqual(await read(), shared);
  await assert.rejects(read(), { code: "INVALID_RESPONSE" });
});

test("binding at the deadline before the timer runs drops the expired write only", async (t) => {
  const { transport, parent, bind } = channel(t);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const received: string[] = [];
  parent.onmessage = ({ data }) => {
    received.push(data.op);
    parent.postMessage({ id: data.id, ok: true, data: [] });
  };
  const write = transport.request("db.query", {
    table: "notes",
    action: "insert",
    values: { texte: "old" },
  });
  now = 1000;
  const read = transport.request("auth.user", {});
  bind();
  await assert.rejects(write, { code: "TIMEOUT" });
  await read;
  assert.deepEqual(received, ["auth.user"]);
});

test("queued calls snapshot nested arguments and reject clone failures before binding", async (t) => {
  const { transport, parent, bind } = channel(t);
  const input = { tags: ["original"] };
  const call = transport.request("connections.call", {
    alias: "demo",
    tool: "find",
    input,
  });
  input.tags[0] = "changed";
  parent.onmessage = ({ data }) =>
    parent.postMessage({ id: data.id, ok: true, data: data.args.input });
  bind();
  assert.deepEqual(await call, { tags: ["original"] });
  const queued = channel(t);
  await assert.rejects(
    queued.transport.request("db.query", {
      table: "notes",
      action: "select",
      filters: [{ column: "id", value: () => 0 }],
    }),
    { code: "SEND_FAILED" },
  );
});

test("public overflow still refreshes, backs off and resumes watching without masking other errors", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tick = async (ms: number) => {
    now += ms;
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  const reads: number[] = [];
  const watches: unknown[] = [];
  const errors: unknown[] = [];
  const stop = subscribe({
    async request(op, args) {
      assert.equal(op, "db.watch");
      watches.push(args);
      if (watches.length <= 2) throw new MilkError("PUBLIC_WATCH_LIMIT", "Busy");
      if (watches.length === 3) return { cursor: "0" };
      throw new MilkError("FORBIDDEN", "Access revoked");
    },
  }, "notes", () => { reads.push(now); }, error => errors.push(error));
  t.after(stop);
  await tick(0);
  assert.deepEqual(reads, [0]);
  await tick(14999);
  assert.equal(watches.length, 1);
  await tick(1);
  await tick(15000);
  assert.deepEqual(reads, [0, 15000, 30000]);
  assert.equal(errors.length, 0);
  await tick(100);
  assert.deepEqual(watches[3], { table: "notes", cursor: "0" });
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof MilkError && errors[0].code === "FORBIDDEN");
  await tick(30000);
  assert.equal(watches.length, 4);
});

test("switching dashboard views releases queued and active watch requests immediately", async t => {
  const { transport, parent, bind } = channel(t);
  const errors: unknown[] = [];
  const start = () => subscribe(transport, "stock", () => { throw Error("stale refresh"); }, e => errors.push(e));
  for (let i = 0; i < 100; i++) {
    const stop = start();
    await Promise.resolve();
    stop();
  }
  bind();
  const active = new Set<string>();
  let watches = 0;
  parent.onmessage = ({ data }) => {
    if (data.type === "milk:unwatch") {
      assert.deepEqual(Object.keys(data).sort(), ["id", "type", "v"]);
      assert.ok(active.delete(data.id));
    } else if (data.op === "db.watch") {
      watches++;
      active.add(data.id);
    } else parent.postMessage({ id: data.id, ok: true, data: "done" });
  };
  for (let i = 0; i < 100; i++) {
    const stop = start();
    await Promise.resolve();
    stop();
  }
  assert.equal(await transport.request("auth.user", {}), "done");
  assert.equal(watches, 100);
  assert.equal(active.size, 0);
  assert.deepEqual(errors, []);
});
