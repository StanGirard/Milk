import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { consoleGuard } from "./console.js";

test("detect an invitation token logged before the link dialog closes", async () => {
  const guard = consoleGuard([]);
  const token = randomUUID();
  await guard.issue(async () => {
    guard.observe("issued " + token);
    return "#token=" + token;
  }, link => link.slice(7));
  assert.equal(guard.safe(), false);
});

test("detect a CLI token during issuance even after more messages arrive", async () => {
  const guard = consoleGuard([]);
  const token = randomUUID();
  await guard.issue(async () => {
    guard.observe("created " + token);
    guard.observe("closed");
    return token;
  });
  assert.equal(guard.safe(), false);
});

test("clean issuance still checks known values after the dialog closes", async () => {
  const guard = consoleGuard([]);
  const token = await guard.issue(async () => {
    guard.observe("created");
    return randomUUID();
  });
  assert.equal(guard.safe(), true);
  guard.observe(token);
  assert.equal(guard.safe(), false);
});

test("fail closed on message count or size overflow without exposing content", async () => {
  for (const messages of [Array(65).fill(""), ["x".repeat(65536), "x"]]) {
    const guard = consoleGuard([]);
    await guard.issue(async () => {
      messages.forEach(guard.observe);
      return randomUUID();
    });
    assert.equal(guard.safe(), false);
  }
});
