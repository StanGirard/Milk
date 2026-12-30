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

test("a counter and its optional row travel once in the same validated request", async t => {
  const { client, parent } = setup(t);
  const received: unknown[] = [];
  parent.onmessage = ({ data: { id, args } }) => {
    received.push(args);
    parent.postMessage({ id, ok: true, data: [{ quantity: 6 }] });
  };
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const items = client.from("items");
  const values = { item: id, change: -1 };
  const append = { table: "movements", values };
  const update = items.increment("quantity", -1, { id, min: 0, append }).select("quantity");
  values.change = 5;
  assert.deepEqual((await update).data, [{ quantity: 6 }]);
  assert.deepEqual((await update).data, [{ quantity: 6 }]);
  for (const bad of [{}, { change: NaN }, [values], null]) {
    const result = await items.increment("quantity", -1, { id, append: { ...append, values: bad as typeof values } });
    assert.equal(result.error?.code, "INVALID_VALUE");
  }
  assert.deepEqual(received, [{
    table: "items", action: "increment", columns: "quantity",
    increment: { column: "quantity", id, min: 0, by: -1, append: { table: "movements", values: { item: id, change: -1 } } },
  }]);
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

test("order, limit and single rows apply to the loaded result", async (t) => {
  const { client, parent } = setup(t);
  const sent: unknown[] = [];
  const rows: Record<string, unknown>[] = [
    { id: "a", titre: "Zoo", at: "2026-01-01T10:00:00+00:00", rang: null },
    { id: "b", titre: "Été", at: "2026-01-01T10:00:00.5+00:00", rang: 10 },
    { id: "c", titre: "abri", at: "2026-01-01T10:00:00.45+00:00", rang: 9 },
  ];
  const initial = [...rows];
  parent.onmessage = ({ data: { id, args } }) => {
    sent.push(args.columns);
    const keys = args.columns?.split(",").map((key: string) => key.trim());
    const found = rows.filter(row => !args.filters || row.id === args.filters[0].value);
    parent.postMessage({ id, ok: true, data: keys
      ? found.map(row => Object.fromEntries(keys.map((key: string) => [key, row[key]]))) : found });
  };
  const items = client.from("items");
  const ids = async (query: PromiseLike<{ data: { id?: unknown }[] | null }>) =>
    (await query).data?.map(row => row.id).join("");
  assert.equal(await ids(items.select().order("titre")), "cba");
  assert.equal(await ids(items.select().order("at")), "acb");
  assert.equal(await ids(items.select().order("at", { ascending: false })), "bca");
  assert.equal(await ids(items.select().order("rang")), "cba");
  assert.equal(await ids(items.select().order("rang", { ascending: false }).limit(2)), "bc");
  // A json column sorts by type, then by value, whatever the first order.
  const mixed = [[10], "10", { a: 1 }, 9, "9", [9, 1], true, null, 10];
  rows.splice(0, rows.length, ...mixed.map(json => ({ json })));
  for (let i = 0; i < 2; i++) {
    const { data } = await items.select().order("json");
    assert.deepEqual(data?.map(row => (row as Record<string, unknown>).json), [true, 9, 10, "10", "9", [10], [9, 1], { a: 1 }, null]);
    rows.reverse();
  }
  rows.splice(0, rows.length, ...initial);
  // A field used only for ordering is fetched and stays out of the result.
  assert.deepEqual((await items.select("id").order("at").limit(1)).data, [{ id: "a" }]);
  assert.equal(sent.at(-1), "id,at");
  assert.equal((await items.select().order("absent")).error?.code, "INVALID_QUERY");
  assert.equal((await items.select().eq("id", "b").single()).data?.titre, "Été");
  assert.deepEqual(await items.select().eq("id", "z").maybeSingle(), { data: null, error: null });
  assert.equal((await items.select().eq("id", "z").single()).error?.code, "NO_ROWS");
  assert.equal((await items.select().single()).error?.code, "MULTIPLE_ROWS");
  assert.deepEqual((await items.insert({ titre: "x" }).select("id").limit(1)).error?.code, "INVALID_QUERY");
});

test("values the player would drop are converted or refused by name without a request", async (t) => {
  const { client, parent } = setup(t);
  const sent: { values?: unknown }[] = [];
  parent.onmessage = ({ data }) => {
    sent.push(data.args);
    parent.postMessage({ id: data.id, ok: true, data: [] });
  };
  const items = client.from("items");
  const unsafe = (value: unknown) => value as Parameters<typeof items.update>[0];
  const now = new Date(0);
  await items.insert(unsafe({ titre: "x", client: undefined, meta: { at: now, skip: undefined } }));
  assert.deepEqual(sent.pop()!.values, { titre: "x", meta: { at: now.toISOString() } });
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  for (const [value, name] of [
    [{ total: NaN }, /total.*NaN/], [{ total: Infinity }, /total/], [{ at: new Date("x") }, /at.*Date/],
    [{ tags: ["a", undefined] }, /tags\[1\].*null/], [{ file: new Blob([]) }, /file.*Blob/],
    [{ run() {} }, /run.*function/], [{ meta: new Map() }, /meta.*Map/], [{ meta: cycle }, /circular/],
    [{ titre: undefined }, /at least one column/], [{}, /at least one column/], [null, /object/],
  ] as [unknown, RegExp][]) {
    for (const query of [items.insert(unsafe(value)), items.update(unsafe(value)).eq("id", "a")]) {
      const { error } = await query;
      assert.equal(error?.code, "INVALID_VALUE");
      assert.match(error!.message, name);
    }
  }
  assert.equal((await items.insert([])).error?.code, "INVALID_VALUE");
  assert.equal((await items.delete().eq("id", () => 0)).error?.code, "INVALID_VALUE");
  assert.equal((await items.delete().eq("id", undefined).eq("titre", "x")).error?.code, "INVALID_FILTER");
  assert.equal((await items.delete().eq("id", "a").limit(1)).error?.code, "INVALID_QUERY");
  await assert.rejects(client.connections.demo!.find!(unsafe({ n: NaN })), { code: "INVALID_VALUE" });
  assert.equal(sent.length, 0);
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

test("email and file helpers cross the port with just the declared payload", async t => {
  const { client: milk, parent } = setup(t);
  const bytes = new Uint8Array(65009);
  crypto.getRandomValues(bytes);
  const image = new File([bytes], "hello.png", { type: "image/png" });
  const file = { id: crypto.randomUUID(), name: image.name, type: image.type, size: image.size, createdAt: new Date().toISOString() };
  const upload = { name: image.name, type: image.type, base64: Buffer.from(bytes).toString("base64") };
  const mail = { to: "team@sample.example", subject: "News", text: "Hello" };
  const receipt = { id: "receipt", simulated: true };
  const operations = [
    ["services.status", {}, { environment: "production", email: "members", storage: "personal" }],
    ["services.status", {}, { environment: "development", email: "simulated", storage: "personal" }],
    ["services.status", {}, { environment: "development", email: "members", storage: "personal" }],
    ["services.status", {}, { environment: "preview", email: "any", storage: "personal" }],
    ["email.send", mail, receipt],
    ["storage.upload", upload, file],
    ["storage.list", { limit: 1, imagesOnly: true }, [file]],
    ["storage.get", { id: file.id }, { ...file, base64: upload.base64 }],
    ["storage.get", { id: file.id }, { ...file, base64: upload.base64 }],
    ["storage.remove", { id: file.id }, { ok: true }],
    ["storage.list", {}, [{ ...file, type: "text/html" }]],
    ["email.send", mail, { id: "oops" }],
  ];
  parent.onmessage = ({ data: { id, op, args } }) => {
    const [expected, values, data] = operations.shift()!;
    assert.equal(op, expected);
    assert.deepEqual(args, values);
    parent.postMessage({ id, ok: true, data });
  };
  assert.deepEqual(await milk.services.status(), { environment: "production", email: "members", storage: "personal" });
  assert.deepEqual(await milk.services.status(), { environment: "development", email: "simulated", storage: "personal" });
  await assert.rejects(milk.services.status(), { code: "INVALID_RESPONSE" });
  await assert.rejects(milk.services.status(), { code: "INVALID_RESPONSE" });
  assert.deepEqual(await milk.email.send(mail), receipt);
  assert.deepEqual(await milk.storage.upload(image), file);
  assert.deepEqual(await milk.storage.list({ limit: 1, imagesOnly: true }), [file]);
  assert.equal(await milk.storage.image(file.id), "data:image/png;base64," + upload.base64);
  assert.deepEqual(new Uint8Array(await (await milk.storage.download(file.id)).arrayBuffer()), bytes);
  await milk.storage.remove(file.id);
  await assert.rejects(milk.storage.list(), { code: "INVALID_RESPONSE" });
  await assert.rejects(milk.email.send(mail), { code: "INVALID_RESPONSE" });
  await assert.rejects(milk.storage.upload(new Blob()), { code: "INVALID_FILE" });
  await assert.rejects(milk.storage.upload(new Blob([new Uint8Array(5242881)])), { code: "FILE_TOO_LARGE" });
  assert.equal(operations.length, 0);
});

test("public environment and API calls validate arguments and convey only names and JSON", async t => {
  const { client: milk, parent } = setup(t);
  const responses = [
    ["env.get", { name: "SITE_TITLE" }, "Rapport"],
    ["env.get", { name: "EMPTY" }, null],
    ["env.get", { name: "WRONG" }, { value: 1 }],
    ["api.call", { name: "stripe_solde", input: {} }, { amount: 10 }],
    ["api.call", { name: "notification", method: "SLACK", input: { text: "Rapport" } }, { sent: true }],
  ];
  parent.onmessage = ({ data: { id, op, args } }) => {
    const [expected, values, data] = responses.shift()!;
    assert.equal(op, expected);
    assert.deepEqual(args, values);
    parent.postMessage({ id, ok: true, data });
  };
  assert.equal(await milk.env.get("SITE_TITLE"), "Rapport");
  assert.equal(await milk.env.get("EMPTY"), null);
  await assert.rejects(milk.env.get("WRONG"), { code: "INVALID_RESPONSE" });
  await assert.rejects(milk.env.get("title"), { code: "VARIABLE_NAME" });
  assert.deepEqual(await milk.api.call("stripe_solde"), { amount: 10 });
  assert.deepEqual(await milk.api.call("notification", { text: "Rapport" }, { method: "SLACK" }), { sent: true });
  await assert.rejects(milk.api.call("constructor"), { code: "API_NAME" });
  await assert.rejects(milk.api.call("bad", { n: Number.NaN }), { code: "INVALID_VALUE" });
  assert.equal(responses.length, 0);
});

test("inter-app reads and submissions preserve a sanitized receipt, never arbitrary responses", async t => {
  const { client, parent } = setup(t);
  const calls: unknown[] = [];
  const replies: unknown[] = [
    { value: 0, simulated: true }, { id: "ticket-2", simulated: false },
    { value: Infinity, simulated: false }, { id: "row", name: "extra", simulated: true }, { value: 9 },
  ];
  parent.onmessage = ({ data: { id, op, args } }) => {
    calls.push({ op, args });
    parent.postMessage({ id, ok: true, data: replies.shift() });
  };
  await assert.rejects(client.apps.call("not-an-alias"), { code: "APP_INPUT" });
  await assert.rejects(client.apps.call("submit", {}, { idempotencyKey: "" }), { code: "APP_INPUT" });
  await assert.rejects(client.apps.call("submit", { amount: NaN }), { code: "INVALID_VALUE" });
  assert.equal(calls.length, 0);
  assert.deepEqual(await client.apps.call("total"), { value: 0, simulated: true });
  assert.deepEqual(await client.apps.call("submit", { amount: 5 }, { idempotencyKey: "cart/2" }),
    { id: "ticket-2", simulated: false });
  assert.deepEqual(calls, [
    { op: "apps.call", args: { name: "total", input: {} } },
    { op: "apps.call", args: { name: "submit", input: { amount: 5 }, idempotencyKey: "cart/2" } },
  ]);
  for (let i = 0; i < 3; i++) await assert.rejects(client.apps.call("total"), { code: "INVALID_RESPONSE" });
});
