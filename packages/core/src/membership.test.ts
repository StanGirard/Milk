import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMemberships } from "./membership.js";
import { MembershipsSchema } from "./organizations.js";

test("the small portal membership parser accepts the same JSON as the HTTP contract", () => {
  const org = { id: "atelier", name: " Montréal ", isAdmin: false };
  const data = { current: org.id, organizations: [org, { ...org, id: "deux", isAdmin: true }] };
  for (const value of [
    null, [], {}, data, { ...data, destination: "deux" }, { ...data, loginProvider: "google" },
    { ...data, loginProvider: "github" }, { ...data, bad: true }, { ...data, organizations: 42 },
    { ...data, destination: null }, { ...data, destination: "trois" }, { ...data, current: "" },
    ...[null, {}, ...[{ name: "" }, { name: "x".repeat(121) }, { name: "a\0b" }, { name: "a\u2029b" },
      { id: "/org" }, { id: false }, { name: null }, { isAdmin: "true" }, { extra: 1 }].map(o => ({ ...org, ...o })),
    ].map(other => ({ ...data, organizations: [org, other] })),
  ]) {
    const check = MembershipsSchema.safeParse(value);
    if (check.success) assert.deepEqual(parseMemberships(value), check.data);
    else assert.throws(() => parseMemberships(value));
  }
});
