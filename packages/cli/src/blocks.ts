import { isUtf8 } from "node:buffer";
import { readdirSync } from "node:fs";
import { planBlocks } from "../../kit/src/install.js";
import { manifestFrom } from "./project.js";
import { optional, read, save } from "./files.js";
import { fail } from "./errors.js";

export function addBlocks(names: string[], options: { revision?: string; dryRun?: boolean; compiled?: boolean }) {
  const frontend = manifestFrom().frontend.replace(/\/$/, "");
  const compiled = options.compiled || /(?:^|\/)(?:dist|out|build)$/.test(frontend) ||
    readdirSync(".").some(name => /^vite\.config\.[cm]?[jt]s$/.test(name));
  const target = compiled ? "src" : frontend;
  const { writes, metadata } = planBlocks({ names, target, compiled, revision: options.revision }, path => {
    if (!optional(path)) return;
    const bytes = read(path);
    if (!isUtf8(bytes)) fail("NOT_UTF8", path + " must be valid UTF-8 before adding blocks.");
    return bytes.toString();
  });
  // Inspect *every* existing target first. The only modified source is the
  // index, written atomically after its referenced files have been added.
  if (!options.dryRun) {
    for (const [path, content] of writes) save(path, content, path === target + "/index.html");
  }
  return { ...metadata, dryRun: !!options.dryRun };
}
