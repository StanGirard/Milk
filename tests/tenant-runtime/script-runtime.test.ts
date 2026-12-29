import assert from "node:assert/strict";
import { test } from "node:test";
import { runScript } from "../../apps/server/src/jobs/script.js";
import { inspectScript } from "../../packages/core/src/api-snapshot.js";
import { JobSchema } from "../../packages/core/src/index.js";
import { scriptIssue } from "../../packages/core/src/script.js";

const date = new Date("2026-03-28T23:30:00Z");
const run = (code: string) => runScript(code, date, "Europe/Paris");

test("scripts run synchronously in a fresh JS interpreter with JSON input and local calendar dates", async () => {
  const report = await runScript(`
    globalThis.marker = true
    return { day: today, scheduled: now, zone: timezone,
      paid: data.items.filter(i => i.paid).reduce((sum, i) => sum + Number(i.amount), 0),
      empty: rows.length, nested: { ok: true }, note: data.note }
  `, date, "Europe/Paris", { items: [{ amount: "12", paid: true }, { amount: 9, paid: false }],
    note: "Ligne\\n avec des guillemets \" et \\." });
  assert.deepEqual(report, { day: "2026-03-29", scheduled: date.toISOString(), zone: "Europe/Paris",
    paid: 12, empty: 0, nested: { ok: true }, note: "Ligne\\n avec des guillemets \" et \\." });
  const result = await run(`
    return { fresh: typeof marker, system: typeof process, io: typeof require, net: typeof fetch,
      logs: typeof console, timers: typeof setTimeout }
  `);
  assert.ok(Object.values(result).every(value => value === "undefined"));
});

test("bad scripts and outputs are bounded without revealing thrown data, extra columns or partial values", async () => {
  for (const code of ["", "const total = 12;", "return", "return obj", "return { broken:", "return import('fs')",
    "return\n{ total: 0 }", "function f() { return 1 }", "async function f() {} return f()"]) {
    if (code === "return obj") assert.equal(scriptIssue(code), undefined);
    else assert.ok(scriptIssue(code));
  }
  assert.ok(!JobSchema.safeParse({ cron: "* * * * *", action: { type: "script", table: "stats",
    code: "//" + "é".repeat(8192) } }).success);
  for (const [code, expected] of [
    ["throw Error('private'); return {}", "JOB_SCRIPT"],
    ["return { total: 0 / 0 }", "JOB_SCRIPT"],
    ["return { total: undefined }", "JOB_SCRIPT"],
    ["return { total: 'x'.repeat(65536) }", "JOB_SIZE"],
    ["return { total: 'x'.repeat(33554432) }", "JOB_SCRIPT"],
    ["return 7", "JOB_RETURN"],
    ["return { api_key: 'synthetic-only' }", "JOB_RETURN"],
    ["return { details: { password: 1 } }", "JOB_RETURN"],
    ["while (true) {} return {}", "JOB_TIMEOUT"],
  ]) {
    await assert.rejects(run(code), error => error instanceof Error && error.message === expected && !error.stack?.includes("private"));
  }
  assert.deepEqual(inspectScript({ total: "number" }, { total: 0, confidential: true }), { error: "JOB_RETURN" });
  assert.deepEqual(inspectScript({ total: "number" }, { total: false }), {
    error: "JOB_FIELDS", detail: { column: "total", expected: "number", actual: "boolean" },
  });
  assert.deepEqual(await run("return { total: 0 }"), { total: 0 });
});
