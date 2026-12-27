import assert from "node:assert/strict";
import { test } from "node:test";
import { reportProblems } from "../src/problems.js";
import type { Transport } from "../src/transport.js";

function setup() {
  const frame = new EventTarget();
  const sent: unknown[] = [];
  const transport = {
    async request(op: string, args: unknown) {
      assert.equal(op, "app.report");
      sent.push(args);
      throw new Error("A failed report must stay silent");
    },
  } as Transport;
  reportProblems(frame as unknown as Window, transport);
  const fire = (type: string, fields: object) => frame.dispatchEvent(Object.assign(new Event(type), fields));
  return { fire, sent };
}

test("uncaught errors, rejections and blocked resources are reported once each", () => {
  const { fire, sent } = setup();
  const crash = { message: "Uncaught TypeError: x is not a function", filename: "https://m/_milk/t/app.js", lineno: 12 };
  fire("error", crash);
  fire("error", crash);
  fire("error", { message: "ResizeObserver loop completed with undelivered notifications.", filename: "", lineno: 0 });
  fire("error", { message: "Script error.", filename: "", lineno: 0 });
  fire("unhandledrejection", { reason: new RangeError("too far") });
  fire("unhandledrejection", { reason: { private: "value" } });
  fire("securitypolicyviolation", {
    effectiveDirective: "script-src-elem", blockedURI: "https://cdn.example/x.js", sourceFile: "", lineNumber: 0,
  });
  assert.deepEqual(sent, [
    { message: crash.message, file: crash.filename, line: 12 },
    { message: 'Script error. Load the script with type="module" to see the details.' },
    { message: "RangeError: too far" },
    { message: "Unhandled rejection without an Error" },
    { message: "Blocked by the Milk sandbox: script-src-elem https://cdn.example/x.js" },
  ]);
});

test("a page load sends at most ten reports with bounded text", () => {
  const { fire, sent } = setup();
  for (let i = 0; i < 30; i++) fire("unhandledrejection", { reason: i + "x".repeat(5000) });
  assert.equal(sent.length, 10);
  assert.equal((sent[0] as { message: string }).message.length, 1000);
});
