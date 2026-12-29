import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { bundleDev } from "../dev/build.mjs";
import { appendFile, chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { kitDefine } from "../../scripts/kit.mjs";
import { create } from "tar";
import { esbuildNotices, notices } from "../../scripts/notices.mjs";

// Rebundle the root build with its npm dependencies for offline installation.
// Only generated files from this explicit list enter the package.
const cwd = await mkdtemp(join(tmpdir(), "milk-package-"));
try {
  const dir = join(cwd, "package");
  await mkdir(dir);
  const { metafile } = await build({
    metafile: true,
    define: kitDefine(),
    entryPoints: ["dist/cli.mjs"],
    outfile: join(dir, "cli.mjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  });
  await appendFile(join(dir, "cli.mjs"), esbuildNotices(metafile, "cli"));
  await chmod(join(dir, "cli.mjs"), 0o755);
  // A standalone build can supply a bare SDK instead of the root build.
  const sdk = await readFile("dist/sdk.js", "utf8");
  const footer = notices();
  await writeFile(join(dir, "sdk.js"), sdk.endsWith(footer) ? sdk : sdk + "\n" + footer);
  await writeFile(join(dir, "package.json"), JSON.stringify({
    name: "milk-cli",
    version: execFileSync(process.execPath, [join(dir, "cli.mjs"), "--version"], { encoding: "utf8" }).trim(),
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
