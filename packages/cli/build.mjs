import { existsSync } from "node:fs";
import { bundleDev } from "../dev/build.mjs";
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { create } from "tar";

// Rebundle the root build with its npm dependencies for offline installation.
// Only generated files from this explicit list enter the package.
const cwd = await mkdtemp(join(tmpdir(), "milk-package-"));
try {
  const dir = join(cwd, "package");
  await mkdir(dir);
  await build({
    entryPoints: ["dist/cli.mjs"],
    outfile: join(dir, "cli.mjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  });
  await chmod(join(dir, "cli.mjs"), 0o755);
  await copyFile("dist/sdk.js", join(dir, "sdk.js"));
  await writeFile(join(dir, "package.json"), JSON.stringify({
    name: "milk-cli",
    version: "1.0.0",
    private: true,
    type: "module",
    engines: { node: "^22.22.0 || ^24.0.0" },
    bin: { milk: "cli.mjs" },
  }));
  const files = ["package/package.json", "package/cli.mjs", "package/sdk.js"];
  // Standalone CLI-only builds have no portal to serve.
  if (existsSync("dist/web/index.html")) {
    await bundleDev(join(cwd, "context"));
    await copyFile("dist/dev.tgz", join(dir, "dev.tgz"));
    files.push("package/dev.tgz");
  }
  await create({
    cwd, file: resolve("dist/milk-cli.tgz"), gzip: true, portable: true, noMtime: true,
  }, files);
} finally {
  await rm(cwd, { recursive: true, force: true });
}
