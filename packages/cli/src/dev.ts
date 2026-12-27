import { fail } from "./errors.js";

// Integration point for packages/dev. Serve the project in process.cwd().
export async function dev(_options: { port?: number }) {
  fail("DEV_UNAVAILABLE", "Local runtime is unavailable in this build.");
}
