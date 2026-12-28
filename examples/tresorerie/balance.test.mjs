import { test } from "node:test";
import assert from "node:assert/strict";
import { daily, delta, expected, morning, sample, serial, summary } from "./web/balance.js";

test("Paris 08:00 remains a calendar event when the clock changes", () => {
  for (const iso of ["2026-03-28T07:00Z", "2026-03-29T06:00Z", "2026-10-24T06:00Z", "2026-10-25T07:00Z"]) {
    const at = Date.parse(iso);
    assert.equal(morning(serial(at)), at);
    assert.equal(expected(at), at);
    assert.equal(expected(at - 1), morning(serial(at) - 1));
  }
});

test("no interpolation on a missing day, no comparison with another currency, last same-day reading wins", () => {
  const now = Date.parse("2026-10-25T12:05Z");
  const input = sample(now);
  const rows = daily(input);
  assert.equal(rows[0].amount, 4821750);
  assert.equal(delta(rows, rows[0], 1), 143325);
  assert.equal(delta(rows, rows[0], 7), 239450);
  assert.match(summary(rows, now, true), /Exemple fictif/);
  const more = { ...input.at(-1), created_at: new Date(now).toISOString(), centimes: 0 };
  const broken = daily([more, input[89], input[87]]);
  assert.equal(broken.length, 2);
  assert.equal(broken[0].amount, 0);
  assert.equal(delta(broken, broken[0], 1), null);
  assert.doesNotMatch(summary(broken, now, false), /Sur un jour|Exemple/);
  assert.match(summary(broken, now + 86400000, false), /manquant/);
  assert.throws(() => daily([{ ...more, devise: "usd" }]));
  assert.throws(() => daily([{ ...more, centimes: null }]));
});
