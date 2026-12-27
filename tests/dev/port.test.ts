import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";
import { choosePort } from "../../packages/cli/src/dev.js";

test("local projects reuse free ports and leave conflicting listeners running", async t => {
  const port = await choosePort();
  assert.equal(await choosePort(undefined, port), port);
  const other = createServer().listen(port, "127.0.0.1");
  t.after(() => { other.close(); });
  await once(other, "listening");
  assert.notEqual(await choosePort(undefined, port), port);
  await assert.rejects(choosePort(port), { code: "PORT_IN_USE" });
  assert.equal(other.listening, true);
});
