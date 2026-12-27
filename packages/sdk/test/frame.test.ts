import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import type { MilkClient } from "../src/client.js";
import { connectParent } from "../src/transport.js";

test(
  "browser IIFE retries ready and accepts exactly one port only from the parent",
  { timeout: 5000 },
  async (t) => {
    const { outputFiles } = await build({
      entryPoints: [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
      format: "iife",
      platform: "browser",
      bundle: true,
      write: false,
    });
    const ready: unknown[] = [];
    const parent = {
      postMessage(message: unknown, target: string) {
        ready.push([message, target]);
      },
    };
    let retry: (() => void) | undefined;
    const frame = Object.assign(new EventTarget(), {
      parent,
      setInterval(callback: () => void) {
        retry = callback;
        return 1;
      },
      clearInterval(id: number) {
        assert.equal(id, 1);
        retry = undefined;
      },
    });
    runInNewContext(outputFiles[0]!.text, {
      window: frame,
      performance,
      structuredClone,
      setTimeout,
      clearTimeout,
    });
    const milk = (frame as typeof frame & { milk: MilkClient }).milk;
    const user = milk.auth.getUser();
    function connect(source: object, ports: MessagePort[], v = 1) {
      frame.dispatchEvent(
        Object.assign(new Event("message"), {
          source,
          ports,
          data: { type: "milk:connect", v },
        }),
      );
    }
    const channels = Array.from({ length: 5 }, () => new MessageChannel());
    t.after(() => {
      for (const { port1, port2 } of channels) {
        port1.close();
        port2.close();
      }
    });
    const ports = channels.map((c) => c.port1);
    connect({}, [ports[0]!]);
    connect(parent, [], 1);
    connect(parent, [ports[1]!], 2);
    connect(parent, [ports[1]!, ports[2]!]);
    assert.ok(retry);
    retry();
    const signal = [{ type: "milk:ready", v: 1 }, "*"];
    assert.equal(JSON.stringify(ready), JSON.stringify([signal, signal]));
    const actor = { id: "a", name: "Ada", email: "ada@example.org" };
    const requests: unknown[] = [];
    channels[3]!.port2.onmessage = ({ data }) => {
      requests.push(data);
      channels[3]!.port2.postMessage({ id: data.id, ok: true, data: actor });
    };
    connect(parent, [ports[3]!]);
    assert.equal(retry, undefined);
    connect(parent, [ports[4]!]);
    assert.deepEqual({ ...(await user) }, actor);
    assert.deepEqual({ ...(await milk.auth.getUser()) }, actor);
    assert.deepEqual(
      requests,
      ["1", "2"].map((id) => ({ id, op: "auth.user", args: {} })),
    );
    assert.equal(ready.length, 2);
  },
);

test("a page opened outside Milk fails at once with the way to run it", async () => {
  const frame: Record<string, unknown> = new EventTarget() as never;
  frame.parent = frame;
  const transport = connectParent(frame as unknown as Window);
  await assert.rejects(transport.request("auth.user", {}), { code: "NOT_EMBEDDED", message: /milk dev/ });
});
