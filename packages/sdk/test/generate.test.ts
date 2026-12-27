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
    { crispy: { allow: ["crispy_find_tenders"] } },
  );
  writeFileSync(join(dir, "client.ts"), source);
  const valid = `import milk, {milk as named} from "./client";
const notes = named.from("notes");
const row = {texte:"hi",score:1,done:false,meta:[null,{}]};
async function check() {
  const user = await milk.auth.getUser();
  const result = await notes.select("id, texte").eq("score", 2);
  if (result.data) result.data[0].texte.toUpperCase();
  await notes.insert([row]);
  await notes.update({done:true}).eq("user_id",user.id);
  await notes.delete().eq("id","n");
  await milk.connections.crispy.crispy_find_tenders({deadline_within_days:7});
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
    "milk.connections.crispy.other({});",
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
