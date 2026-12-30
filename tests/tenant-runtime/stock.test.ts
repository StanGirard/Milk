import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { DatabaseSchemaSchema, DbQuerySchema } from "../../packages/core/src/index.js";
import { createClient } from "../../packages/sdk/src/client.js";
import { MilkError } from "../../packages/sdk/src/transport.js";
import { fixture, project } from "./fixture.js";

test("Stock updates its count and records exactly one movement per accepted adjustment", async t => {
  const { owner, invite, api, pool } = await fixture(t);
  const peer = await invite("peer");
  const input = project("stock");
  const file = new URL("../../examples/stock/milk/schema.yaml", import.meta.url);
  const schema = DatabaseSchemaSchema.parse(parse(readFileSync(file, "utf8")));
  schema.tables.private_log = { visibility: "personal", columns: { quantity: "number", details: "json" } };
  schema.tables.reports = { visibility: "report", columns: { change: "number" } };
  input.source["schema.yaml"] = Buffer.from(JSON.stringify(schema)).toString("base64");
  const { revisionId } = await owner.request("deploy", "POST", input);
  await owner.request("apps/stock/members/" + peer.id, "PUT", { role: "viewer" });
  function session(actor: typeof owner) {
    return createClient({
      async request(op, args) {
        const reply = await actor.request("apps/stock/runtime", "POST", { revisionId, request: { id: "data", op, args } });
        if (!reply.ok) throw new MilkError(reply.error.code, reply.error.message);
        return reply.data;
      },
    });
  }
  const first = session(owner);
  const second = session(peer);
  const items = first.from("items");
  const movements = first.from("movements");
  const initial = await items.insert({ name: "Patins", quantity: 7, minimum: 10 }).single();
  assert.ok(initial.data);
  const id = String(initial.data.id);
  const log = { item: id, day: "2026-01-02", change: -1, display_name: "Alice" };
  const append = { table: "movements", values: log };
  const take = (milk: typeof first) => milk.from("items").increment("quantity", -1, { id, min: 0, append })
    .select("quantity").maybeSingle();
  const { rows: [db] } = await pool.query("select app_id, schema_name from milk.environments where revision_id=$1", [revisionId]);
  const base = { actorId: owner.id, appId: db.app_id, environment: "production" as const, revisionId };
  const cursor = (table: string) => api.watch({ ...base, table }, new AbortController().signal);
  const before = await Promise.all([cursor("items"), cursor("movements")]);
  assert.deepEqual((await movements.select()).data, []);
  assert.deepEqual(await take(second), { data: { quantity: 6 }, error: null });
  const current = await items.select("quantity, minimum").eq("id", id).single();
  assert.equal(Number(current.data?.minimum) - Number(current.data?.quantity), 4);
  assert.deepEqual((await movements.select("item, day, change, display_name, user_id")).data, [{ ...log, user_id: peer.id }]);
  const after = await Promise.all([cursor("items"), cursor("movements")]);
  for (const [i, version] of after.entries()) assert.notEqual(version.cursor, before[i].cursor);

  // Fail inside PostgreSQL after the adjustment, independently of request validation.
  await pool.query("alter table " + db.schema_name + ".movements add constraint reject_next check (change > 0) not valid");
  assert.equal((await take(second)).error?.code, "DATA_UNAVAILABLE");
  await pool.query("alter table " + db.schema_name + ".movements drop constraint reject_next");
  for (const [table, values] of [
    ["absent", { change: -1 }], ["movements", { item: 1 }], ["movements", { user_id: owner.id }],
    ["reports", { change: 1 }],
  ] as const) {
    const result = await items.increment("quantity", -1, { id, append: { table, values } });
    assert.equal(result.error?.code, table === "reports" ? "READ_ONLY_REPORT" : "INVALID_DATA");
  }
  const query = { action: "increment", table: "items", increment: { column: "quantity", id, by: -1, append } } as const;
  for (const values of [[], [log], null, { change: NaN }]) {
    assert.equal(DbQuerySchema.safeParse({ ...query, increment: { ...query.increment, append: { ...append, values } } }).success, false);
  }
  await assert.rejects(api.query({ ...base, actorId: "public", publicShare: "unused", query }), { code: "FORBIDDEN" });
  assert.deepEqual((await items.increment("quantity", 0, { id, append })).data, []);
  assert.deepEqual((await items.increment("quantity", 1, { id, max: 6, append })).data, []);
  assert.equal((await items.select().single()).data?.quantity, 6);
  assert.equal((await movements.select()).data?.length, 1);
  assert.deepEqual(await Promise.all([cursor("items"), cursor("movements")]), after);

  const attempts = await Promise.all(Array.from({ length: 10 }, (_, i) => take(i % 2 ? first : second)));
  assert.ok(attempts.every(result => result.error === null));
  assert.deepEqual(attempts.flatMap(result => result.data ? [result.data.quantity] : []).sort(), [0, 1, 2, 3, 4, 5]);
  assert.equal((await items.select().single()).data?.quantity, 0);
  assert.equal((await movements.select()).data?.length, 7);

  const personal = first.from("private_log");
  const values = { quantity: 2, details: ["test", false, { change: 1 }] };
  assert.equal((await items.increment("quantity", 1, { id, append: { table: "private_log", values } })).error, null);
  assert.deepEqual((await personal.select("quantity, details").single()).data, values);
  assert.deepEqual((await second.from("private_log").select()).data, []);
  const otherId = String((await personal.select("id").single()).data?.id);
  assert.deepEqual((await second.from("private_log").increment("quantity", -1, { id: otherId, append })).data, []);
  assert.equal((await movements.select()).data?.length, 7);
});
