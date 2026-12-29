import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { optional, save } from "../../cli/src/files.js";

// Use the compiler installed alongside the plugin. Its CLI works across
// both the JS and native releases. Never download a tool while building.
export function checkTypes(root: string) {
  const pkg = fileURLToPath(import.meta.resolve("typescript/package.json"));
  const compiler = resolve(dirname(pkg), JSON.parse(readFileSync(pkg, "utf8")).bin.tsc);
  const config = ["tsconfig.app.json", "tsconfig.json"].find(optional);
  const path = config ?? ".milk/tsconfig-" + randomUUID() + ".json";
  if (!config) save(path, JSON.stringify({
    compilerOptions: { strict: true, skipLibCheck: true, module: "ESNext", moduleResolution: "Bundler",
      target: "ES2022", allowJs: true, jsx: "react-jsx", types: ["vite/client"] },
    include: ["../src", "../milk/client.ts"],
  }));
  try {
    const result = spawnSync(process.execPath, [compiler, "--noEmit", "--noCheck", "false",
      "--emitDeclarationOnly", "false", "--pretty", "false", "--project", path],
      { cwd: root, encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 120_000 });
    if (result.status === 0) return;
    const diagnostics = (result.stdout || result.stderr || "").split(/\r?\n/).slice(0, 15).join("\n");
    throw new Error("Milk · TypeScript\n" + (diagnostics || result.error?.message || "Compiler failed."));
  } finally {
    if (!config) unlinkSync(path);
  }
}
