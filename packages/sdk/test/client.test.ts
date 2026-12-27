import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createClient } from "../src/client.js";
import { createPortTransport, MilkError } from "../src/transport.js";

function setup(t: TestContext) {
  const { port1, port2 } = new MessageChannel();
  const transport = createPortTransport({ timeoutMs: 2000 });
  transport.bind(port1);
  t.after(() => {
    transport.close();
    port2.close();
  });
  return { client: createClient(transport), parent: port2, transport };
}

test("queries send the exact operation, preserve filters, and execute each write once", async (t) => {
  const { client, parent } = setup(t);
  const received: unknown[] = [];
  const row = { id: "n", texte: "bonjour" };
  parent.onmessage = ({ data: { id, op, args } }) => {
    received.push({ op, args });
    parent.postMessage({
      id,
      ok: true,
      data: args.action === "delete" ? [] : [row],
    });
  };
  const notes = client.from("notes");
  const insert = notes.insert([{ texte: "bonjour" }]);
  assert.equal(received.length, 0);
  const [first, again] = await Promise.all([insert, insert]);
  assert.deepEqual(first, { data: [row], error: null });
  assert.deepEqual(again, first);
  const base = notes.select("id, texte");
  await base.eq("id", "n").eq("texte", "bonjour");
  await base;
  await base.eq("texte", null);
  await notes.update({ texte: "salut" }).eq("id", "n");
  await notes.update({ texte: null }).eq("id", "n");
  assert.deepEqual(await notes.delete().eq("id", "n"), {
    data: [],
    error: null,
  });
  const filter = { column: "id", value: "n" };
  assert.deepEqual(
    received,
    [
      { action: "insert", values: [{ texte: "bonjour" }] },
      {
        action: "select",
        columns: "id, texte",
        filters: [filter, { column: "texte", value: "bonjour" }],
      },
      { action: "select", columns: "id, texte" },
      {
        action: "select",
        columns: "id, texte",
        filters: [{ column: "texte", value: null }],
      },
      { action: "update", values: { texte: "salut" }, filters: [filter] },
      { action: "update", values: { texte: null }, filters: [filter] },
      { action: "delete", filters: [filter] },
    ].map((args) => ({ op: "db.query", args: { table: "notes", ...args } })),
  );
});

test("unfiltered writes never dispatch and database failures resolve as results", async (t) => {
  const { client, parent } = setup(t);
  const error = { code: "DENIED", message: "No access" };
  let count = 0;
  parent.onmessage = ({ data }) => {
    count++;
    parent.postMessage({ id: data.id, ok: false, error });
  };
  const notes = client.from("notes");
  assert.equal(
    (await notes.update({ texte: "x" })).error?.code,
    "FILTER_REQUIRED",
  );
  assert.equal((await notes.delete()).error?.code, "FILTER_REQUIRED");
  assert.equal(
    (await notes.delete().eq("id", undefined)).error?.code,
    "INVALID_FILTER",
  );
  assert.deepEqual(await notes.insert({ texte: "x" }), { data: null, error });
  assert.equal(count, 1);
});

test("connection proxies are not thenable and replies correlate in reverse order", async (t) => {
  const { client, parent } = setup(t);
  const tools = client.connections["crispy"]!;
  assert.equal(await client.connections, client.connections);
  assert.equal(await tools, tools);
  const call = tools["crispy_find_tenders"]!;
  const input = { deadline_within_days: 7 };
  const result = { count: 0, tenders: [] };
  const ids: string[] = [];
  parent.onmessage = ({ data }) => {
    assert.equal(typeof data.id, "string");
    assert.deepEqual(data, {
      id: data.id,
      op: "connections.call",
      args: { alias: "crispy", tool: "crispy_find_tenders", input },
    });
    ids.push(data.id);
    if (ids.length === 2) {
      assert.notEqual(ids[0], ids[1]);
      parent.postMessage({ id: "unrelated", ok: true, data: null });
      parent.postMessage({ id: ids[1], ok: true, data: result });
      parent.postMessage({
        id: ids[0],
        ok: false,
        error: { code: "DISCONNECTED", message: "Connect first" },
      });
    }
  };
  const failed = assert.rejects(
    call(input),
    (error) =>
      error instanceof MilkError &&
      error.code === "DISCONNECTED" &&
      error.message === "Connect first",
  );
  assert.deepEqual(await call(input), result);
  await failed;
});

test("malformed envelopes, actors and rows fail closed", async (t) => {
  const { client, parent } = setup(t);
  const responses = [
    { ok: true },
    { ok: false, error: { message: "missing code" } },
    { ok: true, data: null, error: {} },
    { ok: true, data: { id: "only" } },
    { ok: true, data: [null] },
  ];
  parent.onmessage = ({ data }) =>
    parent.postMessage({ id: data.id, ...responses.shift() });
  for (let i = 0; i < 4; i++)
    await assert.rejects(client.auth.getUser(), { code: "INVALID_RESPONSE" });
  assert.equal(
    (await client.from("notes").select()).error?.code,
    "INVALID_RESPONSE",
  );
});

test("connection calls reject non-JSON data and unexpected envelope fields", async (t) => {
  const { client, parent } = setup(t);
  const cycle: unknown[] = [];
  cycle.push(cycle);
  const responses = [
    { data: { tenders: [NaN] } },
    { data: new Date() },
    { data: cycle },
    { data: [], extra: true },
  ];
  parent.onmessage = ({ data }) =>
    parent.postMessage({ id: data.id, ok: true, ...responses.shift() });
  while (responses.length) {
    await assert.rejects(client.connections["crispy"]!["find"]!({}), {
      code: "INVALID_RESPONSE",
    });
  }
});

test("deadlines free capacity and expired writes are never sent on a late bind", async (t) => {
  const { port1, port2 } = new MessageChannel();
  const transport = createPortTransport({ maxPending: 1, timeoutMs: 50 });
  t.after(() => {
    transport.close();
    port2.close();
  });
  const timeout = assert.rejects(
    transport.request("db.query", {
      table: "notes",
      action: "insert",
      values: { texte: "x" },
    }),
    { code: "TIMEOUT" },
  );
  await assert.rejects(transport.request("auth.user", {}), { code: "BUSY" });
  await timeout;
  const received: string[] = [];
  port2.onmessage = ({ data }) => received.push(data.op);
  transport.bind(port1);
  await assert.rejects(transport.request("auth.user", {}), { code: "TIMEOUT" });
  assert.deepEqual(received, ["auth.user"]);
  await assert.rejects(
    transport.request("connections.call", {
      alias: "a",
      tool: "t",
      input: new Proxy({}, {}),
    }),
    { code: "SEND_FAILED" },
  );
  const pending = transport.request("auth.user", {});
  transport.close();
  await assert.rejects(pending, { code: "DISCONNECTED" });
  await assert.rejects(transport.request("auth.user", {}), {
    code: "DISCONNECTED",
  });
});
