import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "../../packages/sdk/src/client.js";
import { MilkError } from "../../packages/sdk/src/transport.js";
import { fixture, project } from "./fixture.js";

test("SDK pages, grouped summaries and simultaneous adjustments respect scope, limits and RLS", async t => {
  const { owner, invite, api, pool } = await fixture(t);
  const peer = await invite("peer");
  const input = project("charts");
  const columns = { quantity: "number", label: "text", visible: "boolean", day: "text" };
  const schema = { tables: {
    stock: { visibility: "team", columns }, private_stock: { visibility: "personal", columns },
  } };
  input.source["schema.yaml"] = Buffer.from(JSON.stringify(schema)).toString("base64");
  const { revisionId } = await owner.request("deploy", "POST", input);
  await owner.request("apps/charts/members/" + peer.id, "PUT", { role: "viewer" });
  function client(actor: typeof owner) {
    return createClient({
      async request(op, args) {
        const response = await actor.request("apps/charts/runtime", "POST", { revisionId, request: { id: "data", op, args } });
        if (!response.ok) throw new MilkError(response.error.code, response.error.message);
        return response.data;
      },
    });
  }
  const milk = client(owner);
  const second = client(peer);
  const stock = milk.from("stock");
  assert.deepEqual(await stock.describe(), { visibility: "team", columns });
  const { rows: [app] } = await pool.query("select id from milk.apps where slug='charts'");
  const base = { appId: app.id, revisionId, environment: "production" as const, actorId: peer.id };
  const cancel = new AbortController();
  const waiting = api.watch({ ...base, table: "stock", cursor: "0" }, cancel.signal);
  const personal = api.watch({ ...base, table: "private_stock", cursor: "0" }, cancel.signal);
  const rows = Array.from({ length: 1000 }, (_, i) => ({
    quantity: i, label: i % 2 === 0 ? "A" : "B", visible: i % 5 === 0, day: i < 500 ? "2026-01-01" : "2026-02-01",
  }));
  assert.equal((await stock.insert(rows)).data?.length, 1000);
  assert.notEqual((await waiting).cursor, "0");
  const extra = (await stock.insert({ quantity: 1000, label: "B", visible: false, day: "2026-02-02" }).single()).data!;
  assert.equal((await stock.select()).error?.code, "TOO_MANY_ROWS");
  const metric = { mode: "metric", operation: "sum", column: "quantity" } as const;
  const series = { action: "series", table: "stock", series: metric } as const;
  assert.equal((await api.query({ ...base, query: series }))[0].value, 500500);
  const browse = { action: "browse", table: "stock", browse: {
    columns: ["quantity", "label"], limit: 1, offset: 0, sort: "quantity", descending: true,
    search: "b", filter: "label",
  } } as const;
  const grid = { ...browse, browse: { ...browse.browse, columns: [...browse.browse.columns] } };
  assert.deepEqual(await api.query({ ...base, query: grid }), [{ quantity: 1000, label: "B" }, { quantity: 999, label: "B" }]);
  assert.deepEqual(await api.query({ ...base, query: { ...grid, browse: { ...grid.browse, search: "%" } } }), []);
  for (const bad of [{ columns: ["user_id"] }, { sort: "day" }, { filter: "day" }, { columns: ["label", "label"] }]) {
    await assert.rejects(api.query({ ...base, query: { ...grid, browse: { ...grid.browse, ...bad } } }), { code: "INVALID_DATA" });
  }
  await assert.rejects(api.query({ ...base, query: { ...series, series: { ...metric, column: "label" } } }), { code: "INVALID_DATA" });
  await assert.rejects(api.query({ ...base, query: { ...series, values: { label: "A" } } }), { code: "INVALID_DATA" });
  const byQty = stock.select("quantity").order("quantity", { ascending: false });
  assert.deepEqual((await byQty.range(0, 1)).data, [{ quantity: 1000 }, { quantity: 999 }]);
  assert.deepEqual((await byQty.range(999, 1000)).data, [{ quantity: 1 }, { quantity: 0 }]);
  assert.deepEqual((await byQty.range(1001, 1005)).data, []);
  assert.equal((await byQty.range(0, 1000)).error?.code, "INVALID_QUERY");
  assert.equal((await stock.select().order("missing").range(0, 9)).error?.code, "INVALID_DATA");
  const metrics = { count: "count", total: { op: "sum", column: "quantity" } } as const;
  assert.deepEqual((await stock.aggregate(metrics).single()).data, { count: 1001, total: 500500 });
  assert.deepEqual((await stock.aggregate(metrics, { groupBy: "label", window: {
    column: "day", from: "2026-01-01", to: "2026-02-01",
  } }).eq("visible", true)).data, [
    { group: "A", count: 50, total: 12250 }, { group: "B", count: 50, total: 12500 },
  ]);
  assert.equal((await stock.aggregate({ total: { op: "sum", column: "label" } })).error?.code, "INVALID_DATA");
  assert.equal((await stock.aggregate(metrics, { groupBy: "quantity" })).error?.code, "TOO_MANY_ROWS");
  assert.equal((await stock.aggregate(metrics, { groupBy: "hidden" })).error?.code, "INVALID_DATA");
  const id = String(extra.id);
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    (i % 2 === 0 ? milk : second).from("stock").increment("quantity", 1, { id }).select("quantity").single()));
  assert.equal(new Set(results.map(r => r.data?.quantity)).size, 12);
  assert.deepEqual((await stock.increment("quantity", -1013, { id, min: 0 })).data, []);
  assert.deepEqual((await stock.increment("quantity", 1, { id, max: 1012 })).data, []);
  assert.equal((await stock.select().eq("id", id).single()).data?.quantity, 1012);
  assert.equal((await stock.increment("label", 1, { id })).error?.code, "INVALID_DATA");

  const own = milk.from("private_stock");
  const privateItem = (await own.insert({ quantity: 2 }).single()).data!;
  assert.deepEqual(await api.query({ ...base, query: { ...series, table: "private_stock" } }), []);
  assert.deepEqual(await api.query({ ...base, query: { ...grid, table: "private_stock", browse: {
    columns: ["quantity"], limit: 10, offset: 0,
  } } }), []);
  assert.deepEqual((await second.from("private_stock").aggregate(metrics).single()).data, { count: 0, total: 0 });
  assert.deepEqual((await second.from("private_stock").increment("quantity", 1, { id: String(privateItem.id) })).data, []);
  const updated = (await own.increment("quantity", 1, { id: String(privateItem.id) }).single()).data;
  assert.equal(updated?.quantity, 3);
  assert.equal(typeof updated?.created_at, "string");
  assert.deepEqual((await own.aggregate(metrics).single()).data, { count: 1, total: 3 });
  cancel.abort();
  assert.equal((await personal).cursor, "0");
  const unchanged = await api.watch({ ...base, table: "private_stock" }, new AbortController().signal);
  assert.equal(unchanged.cursor, "0");
  await assert.rejects(api.watch({ ...base, table: "missing" }, new AbortController().signal), { code: "INVALID_DATA" });
  let calls = 0;
  let ready!: () => void;
  let observed!: () => void;
  const first = new Promise<void>(resolve => { ready = resolve; });
  const next = new Promise<void>(resolve => { observed = resolve; });
  const stop = second.from("stock").subscribe(() => {
    calls++;
    if (calls === 1) ready();
    else { stop(); observed(); }
  });
  await first;
  await stock.increment("quantity", -1, { id });
  await next;
  await stock.increment("quantity", -1, { id });
  assert.equal(calls, 2);
  const { rows: [db] } = await pool.query("select schema_name from milk.environments where environment='production'");
  await pool.query("update " + db.schema_name + ".stock set created_at = " +
    "(((now() at time zone 'UTC')::date - (case when quantity=1010 then 1 when quantity>997 then 3 else 7 end))::timestamp at time zone 'UTC')");
  const weekly = { ...metric, days: 7, compare: true } as const;
  const compare = await api.query({ ...base, query: { ...series, series: weekly } });
  assert.deepEqual(compare.map(({ bucket, value }) => [bucket, value]), [[1, 497503], [0, 3007]]);
  const daily = await api.query({ ...base, query: { ...series, series: { ...metric, mode: "daily", days: 7 } } });
  assert.deepEqual(daily.map(({ bucket, value }) => [bucket, value]), [[3, 1997], [1, 1010]]);
  const latest = await api.query({ ...base, query: { ...series, series: { ...metric, operation: "latest", compare: true } } });
  assert.equal(latest[0].value, 1010);
  assert.equal(latest.length, 2);
  assert.equal((await api.query({ ...base, query: { ...series, series: { operation: "count", mode: "metric" } } }))[0].value, 1001);
});
