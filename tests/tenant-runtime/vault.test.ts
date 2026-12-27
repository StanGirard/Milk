import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { vault } from "../../apps/server/src/connections/vault.js";

test("the same account and endpoint cannot reuse ciphertext across organizations", async () => {
  const bindings = vault(randomBytes(32).toString("hex"));
  const identity = ["person", "directory@1", "https://synthetic.example/mcp"] as const;
  const token = randomBytes(32).toString("hex");
  const legacy = await bindings.seal(...identity, token);
  const second = await bindings.seal(...identity, token, "second");
  assert.equal(await bindings.open(...identity, legacy, "default"), token);
  assert.equal(await bindings.open(...identity, second, "second"), token);
  await assert.rejects(bindings.open(...identity, legacy, "second"), { code: "DISCONNECTED" });
  await assert.rejects(bindings.open(...identity, second, "default"), { code: "DISCONNECTED" });
});
