import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { escapeIdentifier } from "pg";
import { listBlocks } from "../../packages/kit/src/catalog.js";
import { createClient } from "../../packages/sdk/src/client.js";
import { MilkError } from "../../packages/sdk/src/transport.js";
import { fixture, project } from "./fixture.js";

test("the CLI/MCP block examples distinguish a local page, daily totals, a dated balance and read failures", async t => {
  const { owner, pool } = await fixture(t);
  const input = project("catalogue");
  const tables = {
    commandes: { visibility: "team", columns: { produit: "text", quantite: "number", jour: "text" } },
    releves: { visibility: "report", columns: { centimes: "number", devise: "text" } },
  };
  input.source["schema.yaml"] = Buffer.from(JSON.stringify({ tables })).toString("base64");
  const { revisionId } = await owner.request("deploy", "POST", input);
  const { rows: [db] } = await pool.query<{ schema_name: string }>(
    "select schema_name from milk.environments where revision_id=$1", [revisionId]);
  const schema = escapeIdentifier(db.schema_name);
  let offline = false;
  const milk = createClient({
    async request(op, args) {
      if (offline) throw new MilkError("DISCONNECTED", "Offline");
      const { ok, error, data } = await owner.request("apps/catalogue/runtime", "POST",
        { revisionId, request: { id: "catalogue", op, args } });
      if (!ok) throw new MilkError(error.code, error.message);
      return data;
    },
  });

  // Run the actual snippets from the trusted local kit. Only the DOM sinks are stand-ins.
  const { blocks, connected } = listBlocks(["table", "data-table", "metric", "dashboard", "connection-state"]);
  const example = (name: string) => blocks.find(block => block.name === name)!.example;
  assert.match(connected.find(block => block.name === "table")!.description, /server/);
  assert.match(connected.find(block => block.name === "metric")!.example, /operation="latest".*freshness=/);
  const capture = (options: unknown) => options;
  const local = runInNewContext(example("data-table"), { dataTable: capture, milk });
  const balance = { textContent: "" };
  const source = runInNewContext(example("connection-state"), {
    connectionState: capture, milk, document: { querySelector: (id: string) => id === "#solde" && balance },
  });
  let points: unknown;
  const results = {
    replaceChildren() { points = undefined; },
    append(view: { points: unknown }) { points = structuredClone(view.points); },
  };
  const loadDaily = runInNewContext(example("dashboard") + "\nonConnect", {
    dashboard: capture, milk, document: { querySelector: (id: string) => id === "#commandes" && results },
  });
  await pool.query(`insert into ${schema}.commandes (user_id, created_at, produit, quantite, jour)
    select 'demo', timestamptz '2026-03-01 00:00Z' + i * interval '1 minute', 'A', i, '2026-03-01'
    from generate_series(1,1001) i`);
  const page = await local.load();
  assert.equal(page.error, null);
  assert.equal(page.data.length, 50);
  assert.deepEqual(page.data[0], { produit: "A", quantite: 1001 });
  assert.equal(page.data.at(-1).quantite, 952);
  // The initial dashboard shows 14 days. Include both ends and reject the
  // two adjacent dates, even when a single day contains over 1,000 orders.
  await pool.query(`insert into ${schema}.commandes (user_id, jour)
    values ('demo','2026-02-28'), ('demo','2026-03-14'), ('demo','2026-03-15')`);
  await loadDaily();
  assert.deepEqual(points, [
    { date: "2026-03-01", values: { volume: 1001 } },
    { date: "2026-03-14", values: { volume: 1 } },
  ]);

  await pool.query(`insert into ${schema}.releves (user_id, created_at, centimes, devise)
    values ('job/autre','2026-03-03 00:00Z',42,'eur'), ('job/matin','2026-03-02 00:00Z',55,'usd')`);
  assert.deepEqual(await source.onConnect(), []);
  assert.equal(balance.textContent, "");
  await pool.query(`insert into ${schema}.releves (user_id, created_at, centimes, devise)
    select 'job/matin', timestamptz '2026-03-01 00:00Z' + i * interval '1 minute', 1001 - i, 'eur'
    from generate_series(1,1001) i`);
  const [reading] = await source.onConnect();
  assert.equal(reading.centimes, 0);
  assert.ok(balance.textContent.includes(new Date(reading.created_at).toLocaleString("fr-FR")));
  assert.match(balance.textContent, /^0,00\s€ · /);

  offline = true;
  assert.equal((await local.load()).error.code, "DISCONNECTED");
  await assert.rejects(loadDaily(), { code: "DISCONNECTED" });
  assert.equal(points, undefined);
  await assert.rejects(source.onConnect(), { code: "DISCONNECTED" });
  assert.equal(balance.textContent, "");
});
