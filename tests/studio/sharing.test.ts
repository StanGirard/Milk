import assert from "node:assert/strict";
import { test } from "node:test";
import { memberAccess, publishedLink, type AccessSources } from "../../apps/control/src/panels/sharing.js";

const guest = { name: "Alex", email: "alex@example.test", id: "guest", lastLogin: null };
const colleague = { email: "Alex@example.test" };
const visitors = { shareId: "share", fields: {}, available: {}, version: 3, revisionId: "live" };
const sources: AccessSources = { organization: true, directory: { ready: true, guests: [guest] }, visitors };

test("only direct and organization grants confer a Milk member role", () => {
  for (const role of ["viewer", "editor", "owner"] as const) {
    assert.equal(memberAccess(colleague, role, sources).role, role);
    assert.equal(memberAccess(colleague, role, { ...sources, organization: false }).role, role);
  }
  assert.deepEqual(memberAccess(colleague, undefined, sources), {
    role: "viewer", organization: true, guest: "enabled", visitor: "public",
  });
  assert.deepEqual(memberAccess(colleague, undefined, {
    organization: false, visitors: { ...visitors, passwordProtected: true }, directory: { ready: false, guests: [guest] },
  }), { role: undefined, organization: false, guest: "paused", visitor: "protected" });
  assert.deepEqual(memberAccess({ email: "else@example.test" }, undefined, {
    ...sources, organization: false, visitors: { ...visitors, shareId: null },
  }), { role: undefined, organization: false, guest: "off", visitor: "off" });
});

test("unknown sources cannot imply private access or confirm revocation", () => {
  assert.deepEqual(memberAccess(colleague, undefined, {}), {
    role: undefined, organization: undefined, guest: "unknown", visitor: "unknown",
  });
});

test("the member link is stable across revisions and unavailable before first publication", () => {
  const origin = "https://milk.example.test";
  const app = { slug: "tableau", version: 0, revisionId: "proposal", review: { revisionId: "second-draft" } };
  assert.equal(publishedLink(origin, app), undefined);
  for (const version of [1, 2]) {
    assert.equal(publishedLink(origin, { ...app, version }), origin + "/apps/tableau");
  }
});
