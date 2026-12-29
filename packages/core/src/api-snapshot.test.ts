import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshotInput, snapshotIssue, snapshotValues } from "./api-snapshot.js";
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
