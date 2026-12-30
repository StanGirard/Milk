import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { generateClient } from "../src/generate.js";

test("generated client compiles standalone and rejects each invalid usage", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "milk-sdk-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const remote = { source: "other-project", operation: "exposed", contract: "a0b370f0-befe-4408-9085-f45a1c750dca" };
  const source = generateClient(
    {
      history: { visibility: "report", columns: { minor: "number", currency: "text" } },
      changes: { visibility: "team", columns: { delta: "number", label: "text" } },
      notes: {
        columns: {
          texte: "text",
          score: "number",
          done: "boolean",
          meta: "json",
        },
      },
    },
    {
      crispy: {
        connector: "crispy@1",
        identity: "viewer",
        allow: ["crispy_find_tenders", "lookup"],
      },
      next: { connector: "crispy@2", allow: ["crispy_find_tenders"] },
      bids: { connector: "crispy@1", allow: ["crispy_find_tenders"] },
      unrelated: { connector: "other@1", allow: ["crispy_find_tenders"] },
      offline: { allow: ["crispy_find_tenders"] },
    },
    ["solde", "avertir", "slack_alerte", "stripe_solde", "stripe_virements"],
    undefined,
    {
      paid: { ...remote, type: "metric", interactive: true, scheduled: false },
      nightly: { ...remote, type: "metric", interactive: false, scheduled: true },
      new_order: { ...remote, type: "insert", interactive: true, scheduled: false, fields: { name: "text", units: "number", paid: "boolean" } },
    },
  );
  for (const id of Object.values(remote)) assert.ok(!source.includes(id));
  writeFileSync(join(dir, "client.ts"), source);
  const valid = `import milk, { milk as named, type Row, type Values } from "./client.js";
const notes = named.from("notes");
async function report() {
  const history = milk.from("history");
  await history.select("minor, currency").order("created_at", { ascending: false });
  await history.aggregate({ total: { op: "sum", column: "minor" } });
  // @ts-expect-error reports are immutable in the app
  await history.insert({ minor: 2 });
  // @ts-expect-error reports cannot be edited with an atomic increment either
  await history.increment("minor", 2, { id: "x" });
  // @ts-expect-error report rows are never application inputs
  const forbidden: Values<"history"> = { currency: "eur" };
  const total: number = (await milk.apps.call("paid")).value;
  const receipt: string = (await milk.apps.call("new_order", { name: "test", units: 2, paid: true }, { idempotencyKey: "a" })).id;
  // @ts-expect-error a scheduled-only operation is not callable by the browser
  await milk.apps.call("nightly");
  // @ts-expect-error wrong field type
  await milk.apps.call("new_order", { name: "test", units: "many", paid: true }, { idempotencyKey: "a" });
  // @ts-expect-error commands require idempotency
  await milk.apps.call("new_order", { name: "test", units: 2, paid: true });
  // @ts-expect-error a metric does not return a row identifier
  (await milk.apps.call("paid")).id;
  const title: string | null = await milk.env.get("SITE_TITLE");
  const balance = await milk.api.call("solde");
  await milk.api.call("avertir", { text: title });
  await milk.api.call("slack_alerte", { text: "OK" }, { method: "SLACK" });
  // @ts-expect-error Slack cannot be called as an HTTP GET
  await milk.api.call("slack_alerte", { text: "OK" }, { method: "GET" });
  await milk.api.call("stripe_solde");
  await milk.api.call("stripe_virements", { limit: 5 });
  // @ts-expect-error missing Slack text
  await milk.api.call("slack_alerte");
  // @ts-expect-error wrong Slack field
  await milk.api.call("slack_alerte", {message:"OK"});
  // @ts-expect-error balance takes no fields
  await milk.api.call("stripe_solde", { amount: 5 });
  // @ts-expect-error limit must be numeric
  await milk.api.call("stripe_virements", { limit: "5" });
  // @ts-expect-error only actions declared for this app can be called
  await milk.api.call("inconnu");
  // @ts-expect-error action input must be an object
  await milk.api.call("avertir", "example");
  const { data } = await notes.aggregate({ total: { op:"sum", column:"score" }, rows:"count" }, { groupBy:"done" }).eq("texte","today");
  if (data) {
    const total: number = data[0].total;
    const group: boolean | null = data[0].group;
  }
  await notes.select("texte").order("score").range(0,49);
  await notes.increment("score",1,{ id:"x" }).single();
  await notes.increment("score",1,{ id:"x", append: { table:"notes", values:{ texte:"Added" } } }).single();
  const change: Values<"changes"> = { delta: 1, label: null };
  const updated = await notes.increment("score",1,{ id:"x", append:{ table:"changes", values:change } })
    .select("score").maybeSingle();
  updated.data?.score?.toFixed();
  await notes.increment("score", 1, { id: "x", append: target });
  // @ts-expect-error only jobs can append report rows
  await notes.increment("score",1,{id:"x",append:{table:"history",values:{minor:1}}});
  await notes.aggregate({ rows:"count" }, { window:{ column:"score", from:0, to:1 } });
  // @ts-expect-error JSON values cannot be grouped
  await notes.aggregate({ rows:"count" }, { groupBy:"meta" });
  // @ts-expect-error window bounds must match the column
  await notes.aggregate({ rows:"count" }, { window:{ column:"score", from:"0", to:"1" } });
  // @ts-expect-error generated identifiers cannot be used as time windows
  await notes.aggregate({ rows:"count" }, { window:{ column:"id", from:"0", to:"1" } });
  // @ts-expect-error filter required before awaiting delete
  await notes.delete();
  // @ts-expect-error filter required even after choosing returning columns
  await notes.update({done:true}).select("id");
  // @ts-expect-error a counter must be numeric
  await notes.increment("texte",1,{ id:"x" });
  // @ts-expect-error cannot sum text
  await notes.aggregate({ total: { op:"sum", column:"texte" } });
}
const row = {texte:"hi",score:1,done:false,meta:[null,{}]};
const generated = {...row, id:"x", user_id:"u", created_at:"now"};
const full: Row<"notes"> = {...generated, texte:null, score:null, done:null, meta:null};
const batch = [row];
const withId = {...row, id:"x"};
declare const mixed: typeof withId | typeof row;
const withOwner = {...row, user_id:"u"};
const withDate = {...row, created_at:"now"};
const unknownChange = {delta:1, extra:"unknown"};
const otherTable = {delta:1, score:1};
declare const target: { table:"notes"; values:typeof row } | { table:"changes"; values:{delta:number} };
declare const wrongTarget: typeof target | { table:"changes"; values:typeof otherTable };
const input = {deadline_within_days:7};
async function check() {
  const user = await milk.auth.getUser();
  const result = await notes.select("id, texte").eq("score", 2);
  if (result.data) result.data[0].texte?.toUpperCase();
  const all = await notes.select("*").eq("texte",null).eq("meta",null);
  if (all.data) {
    const {id,user_id,created_at,score,done} = all.data[0];
    const metadata: string[] = [id,user_id,created_at];
    score?.toFixed();
    done?.valueOf();
  }
  await notes.insert(batch);
  await notes.insert({meta:[1,{list:[null]}]});
  await notes.insert([{texte:"x"},{score:1}] as const);
  await notes.insert({score:null});
  await notes.insert([{texte:"hi"},{done:null}]);
  await notes.update({texte:null}).eq("score",null);
  await notes.insert([row]);
  await notes.update({done:true}).eq("user_id",user.id);
  await notes.delete().eq("id","n");
  const {count,tenders} = await milk.connections.crispy.crispy_find_tenders({deadline_within_days:7});
  count.toFixed();
  for (const t of tenders) {
    t.opportunityId.toUpperCase();
    const optional: (string|null)[] = [t.externalId,t.buyer,t.title,t.deadline];
    t.daysLeft?.toFixed();
    const empty: typeof t = {
      opportunityId:"x", externalId:null, buyer:null, title:null, deadline:null, daysLeft:null
    };
  }
  const bids = await milk.connections.bids.crispy_find_tenders(input);
  bids.tenders.map(t => t.title);
  await milk.connections.offline.crispy_find_tenders();
  await milk.connections.crispy.lookup({extra:true});
  const latest = await notes.select("id, texte").eq("done",false).order("created_at",{ascending:false}).order("score").limit(20);
  latest.data?.map(n => n.id + n.texte);
  const saved = await notes.insert({texte:"x"}).select("id").single();
  if (!saved.error) saved.data.id.toUpperCase();
  const found = await notes.select().eq("id","n").maybeSingle();
  if (!found.error) found.data?.texte?.trim();
  const save = (patch: Values<"notes">, id: string) => notes.update(patch).eq("id",id).single();
  await save({texte:"x",score:null}, "n");
}
`;
  const invalid = [
    'milk.from("missing");',
    'notes.select("id, missing");',
    'notes.select("wrong");',
    'notes.select().eq("id",42);',
    'notes.delete().eq("wrong","x");',
    'notes.insert({...row,score:"one"});',
    'notes.update({id:"override"});',
    'notes.select("texte").then(r=>r.data?.[0].id);',
    'notes.select("texte").then(r=>r.data?.[0].texte.toUpperCase());',
    'notes.select().then(r=>r.data?.[0].score.toFixed());',
    'notes.select().then(r=>r.data?.[0].done.valueOf());',
    'notes.select().eq("id",null);',
    'notes.insert({});',
    'notes.increment("score",1,{id:"x",append:{table:"notes",values:withOwner}});',
    'notes.increment("score",1,{id:"x",append:{table:"notes",values:mixed}});',
    'notes.increment("score",1,{id:"x",append:{table:"notes",values:{...row,user_id:undefined}}});',
    'notes.increment("score",1,{id:"x",append:{table:"changes",values:unknownChange}});',
    'notes.increment("score",1,{id:"x",append:{table:"changes",values:otherTable}});',
    'notes.increment("score",1,{id:"x",append:wrongTarget});',
    'notes.increment("score",1,{id:"x",append:{table:"notes",values:{score:"x"}}});',
    'notes.increment("score",1,{id:"x",append:{table:"notes",values:{}}});',
    'notes.increment("score",1,{id:"x",append:{table:"notes",values:[row]}});',
    'notes.insert([]);',
    'notes.insert([row,{}]);',
    'notes.insert({texte:"hi",wrong:true});',
    'notes.update({});',
    'notes.update({score:undefined});',
    'notes.insert(full);',
    'notes.insert(withId);',
    'notes.update(mixed);',
    'notes.insert([row,withOwner]);',
    'notes.update(withDate);',
    'notes.update({...row, id:undefined});',
    'notes.insert([{...row,user_id:"u"}]);',
    'notes.update({...row,created_at:null});',
    'notes.update(generated);',
    'const incomplete: Row<"notes"> = {id:"x",user_id:"u",created_at:"now"};',
    'milk.connections.crispy.other({});',
    'milk.connections.crispy.crispy_find_tenders();',
    'milk.connections.crispy.crispy_find_tenders({deadline_within_days:"7"});',
    'milk.connections.crispy.crispy_find_tenders({...input, extra:true});',
    'milk.connections.crispy.crispy_find_tenders(input).then(r=>r.tenders[0].title.toUpperCase());',
    'milk.connections.bids.crispy_find_tenders(input).then(r=>r.tenders[0].daysLeft.toFixed());',
    'milk.connections.next.crispy_find_tenders(input).then(r=>r.tenders);',
    'milk.connections.unrelated.crispy_find_tenders(input).then(r=>r.tenders);',
    'milk.connections.offline.crispy_find_tenders(input).then(r=>r.tenders);',
    'milk.connections.crispy.lookup().then(r=>r.tenders);',
    "milk.connections.other.crispy_find_tenders({});",
    'notes.select().order("missing");',
    'notes.delete().eq("id","n").limit(1);',
    'notes.insert({texte:"x"}).eq("id","n");',
    'notes.select().single().then(r=>r.data.id);',
    'const patch: Values<"notes"> = {id:"x"};',
  ];
  const path = join(dir, "app.ts");
  writeFileSync(path, valid + invalid.join("\n"));
  const program = ts.createProgram([path], {
    strict: true,
    noEmit: true,
    types: [],
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  });
  const errors = ts.getPreEmitDiagnostics(program);
  const lines = errors.map((d) =>
    d.file?.fileName === path && d.start !== undefined
      ? d.file.getLineAndCharacterOfPosition(d.start).line
      : -1,
  );
  assert.deepEqual(
    lines,
    invalid.map((_, i) => valid.split("\n").length - 1 + i),
    errors
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))
      .join("\n"),
  );
});

test("then is reserved only for connection aliases and tools", () => {
  assert.throws(() => generateClient({}, { then: { allow: ["find"] } }), /then/);
  assert.throws(() => generateClient({}, { demo: { allow: ["then"] } }), /then/);
  assert.doesNotThrow(() =>
    generateClient({ then: { columns: { then: "json" } } }),
  );
});
