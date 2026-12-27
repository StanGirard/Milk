import assert from "node:assert/strict";
import { test } from "node:test";
import { readResult } from "../../apps/server/src/data/postgrest.js";

const limit = 10 * 1024 * 1024;

test("an exact 10 MiB response is accepted", async () => {
  const body = "[]".padEnd(limit);
  assert.deepEqual(await readResult(new Response(body)), []);
});

test("cancel a chunked response on the first excess byte before parsing JSON", async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(limit));
      controller.enqueue(new Uint8Array(1));
    },
    pull() {
      throw new Error("read beyond the limit");
    },
    cancel() {
      cancelled = true;
    },
  }, { highWaterMark: 0 });
  await assert.rejects(readResult(new Response(stream)), { status: 413, code: "DATA_TOO_LARGE" });
  assert.equal(cancelled, true);
});
