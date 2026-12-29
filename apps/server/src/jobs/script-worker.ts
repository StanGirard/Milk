// Self-contained entry point for both the production bundle and node:test.
// There are no host functions, module loaders or shared runtimes in this VM.
import { parentPort, workerData } from "node:worker_threads";
import { DefaultIntrinsics, newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import release from "@jitl/quickjs-wasmfile-release-sync";

async function evaluate({ code, input }: { code: string; input: string }) {
  const wasm = await newQuickJSWASMModuleFromVariant(Promise.resolve(release));
  const runtime = wasm.newRuntime();
  runtime.setMemoryLimit(16 * 1024 * 1024);
  runtime.setMaxStackSize(256 * 1024);
  const deadline = performance.now() + 300;
  let interrupted = false;
  runtime.setInterruptHandler(() => interrupted ||= performance.now() >= deadline);
  const vm = runtime.newContext({ intrinsics: { ...DefaultIntrinsics, Promise: false, Proxy: false, TypedArrays: false } });
  try {
    const bytes = vm.newString(input);
    vm.setProp(vm.global, "inputBytes", bytes);
    bytes.dispose();
    // Decode the input as data. The function returns through the interpreter's
    // JSON encoder. Neither values thrown by the script nor stacks leave it.
    const prefix =
      '(function (input, run, encode, finite) { "use strict";\n' +
      '  const value = run(input.data, input.rows, input.now, input.today, input.timezone);\n' +
      '  return encode(value, (_, v) => {\n' +
      '    if (typeof v === "undefined" || typeof v === "function" || typeof v === "symbol" ||\n' +
      '        (typeof v === "number" && !finite(v))) throw new Error();\n' +
      '    return v;\n' +
      '  });\n' +
      '})(JSON.parse(inputBytes), function(data, rows, now, today, timezone) { "use strict";\n';
    const result = vm.evalCode(prefix + code + '\n}, JSON.stringify, Number.isFinite)', "task.js", { type: "global" });
    try {
      if (interrupted) return { error: "JOB_TIMEOUT" };
      if (result.error) {
        const error = result.error;
        if (vm.typeof(error) === "object") {
          const field = (key: string) => vm.getProp(error, key).consume(value =>
            vm.typeof(value) === "string" ? vm.getString(value) : "");
          const name = field("name");
          const frame = /\(task\.js:(\d+):\d+\)/.exec(field("stack"));
          const line = Number(frame?.[1]) - (prefix.split("\n").length - 1);
          if (line > 0 && line <= code.split(/\r\n|[\r\n\u2028\u2029]/).length) {
            const type = ["ReferenceError", "TypeError", "RangeError"].includes(name) ? name : "Error";
            return { error: "JOB_SCRIPT", fault: { line, type } };
          }
        }
        return { error: "JOB_SCRIPT" };
      }
      if (vm.typeof(result.value) !== "string") return { error: "JOB_SCRIPT" };
      const json = vm.getString(result.value);
      const bytes = Buffer.byteLength(json);
      if (bytes > 65536) return { error: "JOB_SIZE", bytes };
      return { json };
    } finally { result.dispose(); }
  } finally {
    vm.dispose();
    runtime.dispose();
  }
}

try {
  parentPort!.postMessage(await evaluate(workerData));
} catch {
  parentPort!.postMessage({ error: "JOB_SCRIPT" });
}
