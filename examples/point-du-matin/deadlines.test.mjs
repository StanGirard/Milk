import test from "node:test";
import assert from "node:assert/strict";
import { deadlines, remaining, tender } from "./web/deadlines.js";

test("inclusive calendar windows use local midnight, including across a month boundary", () => {
  const now = new Date(2026, 2, 28, 23, 58);
  const rows = ["2026-03-27", "2026-04-04", "2026-03-30", "2026-03-28", "2026-04-05", "invalid"]
    .map((deadline) => tender({ deadline }, now))
    .filter(Boolean);
  assert.deepEqual(
    deadlines(rows).map((row) => row.days),
    [0, 2, 7],
  );
  assert.deepEqual(
    deadlines(rows, true).map((row) => remaining(row.days)),
    ["Aujourd’hui", "J − 2"],
  );
  assert.equal(remaining(1), "Demain");
});
test("stable note identifiers distinguish synthetic and connected tenders", () => {
  const now = new Date();
  const item = {
    title: "Bibliothèque",
    buyer: { name: "Ville" },
    deadline: now.toISOString(),
    externalId: "",
    opportunityId: "0",
  };
  assert.equal(tender(item, now).client, "Ville");
  assert.equal(tender(item, now).key, "crispy:0");
  assert.equal(tender({ ...item, externalId: 42 }, now).key, "crispy:42");
  assert.equal(tender(item, now, true).key, "sample:0");
  assert.equal(tender(null, now), null);
});
