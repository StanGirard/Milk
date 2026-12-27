import { execFileSync } from "node:child_process";
import { globSync } from "node:fs";

const tests = globSync("**/*.test.{ts,tsx,mts,cts,js,mjs,cjs}", {
  exclude: ["**/node_modules/**", "**/dist/**", "**/.git/**"],
});
if (!tests.length) throw new Error("No tests found");
execFileSync(process.execPath, ["--import", "tsx", "--test", ...tests.sort()], { stdio: "inherit" });
