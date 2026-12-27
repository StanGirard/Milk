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
  const source = generateClient(
    {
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
      crispy: { connector: "crispy@1", allow: ["crispy_find_tenders", "other"] },
      bids: { connector: "crispy@1", allow: ["crispy_find_tenders"] },
      unrelated: { connector: "other@1", allow: ["crispy_find_tenders"] },
      offline: { allow: ["crispy_find_tenders"] },
    },
  );
  writeFileSync(join(dir, "client.ts"), source);
  const valid = `import milk, {milk as named, type Row} from "./client";
const notes = named.from("notes");
const row = {texte:"hi",score:1,done:false,meta:[null,{}]};
const generated = {...row, id:"x", user_id:"u", created_at:"now"};
const full: Row<"notes"> = {...generated, texte:null, score:null, done:null, meta:null};
const batch = [row];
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
  }
  const bids = await milk.connections.bids.crispy_find_tenders(input);
  bids.tenders.map(t => t.title);
  await milk.connections.offline.crispy_find_tenders();
  await milk.connections.crispy.other({extra:true});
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
    'notes.insert([]);',
    'notes.insert([row,{}]);',
    'notes.insert({texte:"hi",wrong:true});',
    'notes.update({});',
    'notes.update({score:undefined});',
    'notes.insert(full);',
    'notes.insert([{...row,user_id:"u"}]);',
    'notes.update({...row,created_at:null});',
    'notes.update(generated);',
    'const incomplete: Row<"notes"> = {id:"x",user_id:"u",created_at:"now"};',
    'milk.connections.crispy.missing({});',
    'milk.connections.crispy.crispy_find_tenders();',
    'milk.connections.crispy.crispy_find_tenders({deadline_within_days:"7"});',
    'milk.connections.crispy.crispy_find_tenders({...input, extra:true});',
    'milk.connections.crispy.crispy_find_tenders(input).then(r=>r.tenders[0].title.toUpperCase());',
    'milk.connections.bids.crispy_find_tenders(input).then(r=>r.tenders[0].daysLeft.toFixed());',
    'milk.connections.unrelated.crispy_find_tenders(input).then(r=>r.tenders);',
    'milk.connections.offline.crispy_find_tenders(input).then(r=>r.tenders);',
    'milk.connections.crispy.other().then(r=>r.tenders);',
    "milk.connections.other.crispy_find_tenders({});",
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
