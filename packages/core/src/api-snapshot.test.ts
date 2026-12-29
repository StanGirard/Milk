import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshotInput, snapshotIssue, snapshotValues } from "./api-snapshot.js";
import type { ActionSignature } from "./integrations.js";
import { ApiSnapshotSchema, type ApiSnapshot } from "./project.js";

const action: ApiSnapshot = {
  type: "api_snapshot", api: "stats", method: "POST", table: "history", fields: { views: "data.0.views" },
  input: { path: "/stats", body: { from: "{{month_start}}", when: ["{{today}}", "{{yesterday}}", "{{week_ago}}"],
    window: "{{hour_ago}}/{{now}}", count: 0, active: false, optional: null } },
};

test("a job uses its local calendar across daylight saving while its exact window uses UTC", () => {
  const now = new Date("2025-03-31T22:30:00Z");
  const call = snapshotInput(action, now, "Europe/Paris");
  assert.deepEqual(call.input.body, {
    from: "2025-04-01", when: ["2025-04-01", "2025-03-31", "2025-03-25"],
    window: "2025-03-31T21:30:00.000Z/2025-03-31T22:30:00.000Z", count: 0, active: false, optional: null,
  });
  assert.equal((snapshotInput(action, now).input.body as { from: string }).from, "2025-03-01");
  assert.match(snapshotIssue({ ...action, input: { param: "{{unknown}}" } })!, /Date variables/);
  assert.ok(!JSON.stringify(call).includes("{{"));
});

test("rolling six-month windows, adjacent weeks and GraphQL aliases use the job calendar", () => {
  const input = {
    path: "/graphql",
    body: {
      months: ["{{month_start-5}}", "{{month_start-4}}", "{{month_start-3}}", "{{month_start-2}}",
        "{{month_start-1}}", "{{month_start}}", "{{month_start+1}}"],
      days: ["{{today-13}}", "{{today-7}}", "{{today-6}}", "{{today}}"],
      week: ["{{week_start}}", "{{week_end}}", "{{week_start-2}}", "{{week_end-2}}"],
      query: 'query {w_{{week_start-1|id}}: tickets(from: "{{week_start-1}}", to: "{{week_end-1}}") {totalCount}}',
      "{{today-6}}": "d_{{today-6|id}}",
    },
  };
  const job = { ...action, input };
  const now = new Date("2026-12-29T11:00:00Z");
  assert.deepEqual(snapshotInput(job, now, "Europe/Paris").input.body, {
    months: ["2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01", "2027-01-01"],
    days: ["2026-12-16", "2026-12-22", "2026-12-23", "2026-12-29"],
    week: ["2026-12-28", "2027-01-03", "2026-12-14", "2026-12-20"],
    query: 'query {w_2026_12_21: tickets(from: "2026-12-21", to: "2026-12-27") {totalCount}}',
    "{{today-6}}": "d_2026_12_23",
  });
  const midnight = new Date("2026-12-31T23:30:00Z");
  const window = { ...job, input: { bounds: "{{month_start-5}}/{{month_start+1}}" } };
  assert.equal(snapshotInput(window, midnight, "Europe/Paris").input.bounds, "2026-08-01/2027-02-01");
  assert.equal(snapshotInput(window, midnight, "America/New_York").input.bounds, "2026-07-01/2027-01-01");
  assert.equal(input.body.months[0], "{{month_start-5}}", "the same saved request is reusable");
});

test("month ends, leap days, Monday and Sunday stay anchored across both DST transitions", () => {
  const request = { ...action, input: {
    dates: ["{{today-1}}", "{{today+1}}", "{{week_start}}", "{{week_end}}", "{{month_start-1|id}}"],
  } };
  const dates = (at: string) => snapshotInput(request, new Date(at), "Europe/Paris").input.dates;
  assert.deepEqual(dates("2024-02-29T23:30Z"), ["2024-02-29", "2024-03-02", "2024-02-26", "2024-03-03", "2024_02_01"]);
  assert.deepEqual(dates("2024-03-31T21:59Z"), ["2024-03-30", "2024-04-01", "2024-03-25", "2024-03-31", "2024_02_01"]);
  assert.deepEqual(dates("2024-03-31T22:00Z"), ["2024-03-31", "2024-04-02", "2024-04-01", "2024-04-07", "2024_03_01"]);
  assert.deepEqual(dates("2024-10-27T00:30Z"), dates("2024-10-27T01:30Z"));
  assert.deepEqual(dates("2024-10-27T23:01Z"), ["2024-10-27", "2024-10-29", "2024-10-28", "2024-11-03", "2024_09_01"]);
});

test("reject malformed or unbounded offsets during both validation and execution", () => {
  for (const token of ["today-0", "today+0", "today-01", "today+367", "today-367", "today-1000", "today-1.5",
    "week_start+54", "week_end-54", "month_start+25", "month_start-25", "week_start--1", "week_ago-2",
    "yesterday+1", "today -1", "today|id-1", "month_start|date", "now|id", "hour_ago+1", "__proto__", ""]) {
    const request = { ...action, input: { param: "{{" + token + "}}" } };
    assert.match(snapshotIssue(request)!, /Date variables/, token);
    assert.throws(() => snapshotInput(request, new Date(0)), /JOB_INPUT/, token);
  }
  for (const bad of ["{{today-7", "{{today-7}", "{{{{today}}}}", "{{now}}".repeat(1500)]) {
    assert.match(snapshotIssue({ ...action, input: { param: bad } })!, /Date variables/);
  }
  const bounds = ["{{today-366}}", "{{today+366}}", "{{week_start-53}}", "{{week_end+53}}",
    "{{month_start-24}}", "{{month_start+24}}", "{{yesterday|id}}", "{{week_ago|id}}"];
  assert.equal(snapshotIssue({ ...action, input: { bounds } }), undefined);
});

test("substitution preserves scheduled access, method, field and destination restrictions", () => {
  const allowed: ActionSignature = { name: "stats", method: "POST", execution: "scheduled", dynamic: true,
    fields: ["path", "query", "body"], required: ["path"] };
  const request = { ...action, input: { path: "/stats", query: { from: "{{today-6}}" } } };
  assert.equal(snapshotIssue(request, allowed), undefined);
  assert.match(snapshotIssue(request, { ...allowed, execution: undefined })!, /scheduled access/);
  assert.match(snapshotIssue(request, { ...allowed, method: "GET" })!, /match GET/);
  assert.match(snapshotIssue({ ...request, input: { ...request.input, headers: "{{today}}" } }, allowed)!, /unknown field/);
  for (const path of ["https://example.org/{{today-6}}", "//{{today|id}}", "/../{{week_end}}", "/stats?q={{month_start}}"]) {
    assert.match(snapshotIssue({ ...action, input: { path } }, allowed)!, /relative path/);
  }
});

test("snapshot extraction preserves zero and false and rejects partial responses atomically", () => {
  const response = { data: [{ views: 0, active: false }] };
  const columns = { views: "number", active: "boolean", size: "number", raw: "json" } as const;
  const fields = { ...action.fields, active: "data.0.active", size: "data.length", raw: "$" };
  assert.deepEqual(snapshotValues(fields, columns, response), { views: 0, active: false, size: 1, raw: response });
  for (const value of [null, { data: [] }, { data: [{ views: "0", active: false }] },
    { data: [{ views: 0, active: null }] }, { ...response, errors: [{ message: "partial" }] },
    { ...response, large: "a".repeat(65536) }]) assert.equal(snapshotValues(fields, columns, value), undefined);
  for (const path of ["data..size", "data.prototype", "constructor", "data.__proto__.field"]) {
    assert.equal(ApiSnapshotSchema.safeParse({ ...action, fields: { size: path } }).success, false);
  }
  assert.equal(snapshotValues({ size: "data.0.toString" }, columns, response), undefined);
});
