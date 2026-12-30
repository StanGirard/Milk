import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { create } from "tar";
import ts from "typescript";
import { kitDefine } from "../../scripts/kit.mjs";
import { esbuildNotices } from "../../scripts/notices.mjs";

const cwd = await mkdtemp(join(tmpdir(), "milk-vite-"));
try {
  const dir = join(cwd, "package");
  await mkdir(dir);
  const { metafile } = await build({
    metafile: true, define: kitDefine(),
    entryPoints: ["packages/vite/src/index.ts"], outfile: join(dir, "index.mjs"),
    bundle: true, external: ["typescript", "vite"], platform: "node", target: "node22", format: "esm",
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  });
  await appendFile(join(dir, "index.mjs"), esbuildNotices(metafile, "vite"));
  const react = "packages/vite/src/react.ts";
  const entry = await build({ entryPoints: [react], outfile: join(dir, "react.mjs"), format: "esm",
    metafile: true, bundle: true, platform: "browser", target: "es2022", external: ["react"] });
  await appendFile(join(dir, "react.mjs"), esbuildNotices(entry.metafile, "vite"));
  const types = ts.transpileDeclaration(await readFile(react, "utf8"), {
    fileName: react, compilerOptions: { isolatedDeclarations: true },
  });
  if (types.diagnostics?.length) throw Error("Invalid React declarations: " + types.diagnostics[0].messageText);
  await writeFile(join(dir, "react.d.mts"), types.outputText);
  await writeFile(join(dir, "index.d.mts"), [
    'import type { Plugin } from "vite";',
    'export type MilkOptions = { blocks?: string[]; registryRevision?: string; strict?: boolean };',
    'export default function milk(options?: MilkOptions): Plugin;',
    "",
  ].join("\n"));
  await writeFile(join(dir, "package.json"), JSON.stringify({
    name: "@milk/vite", version: "1.10.1", private: true, type: "module",
    engines: { node: "^22.22.0 || ^24.0.0" },
    exports: {
      ".": { types: "./index.d.mts", import: "./index.mjs" },
      "./react": { types: "./react.d.mts", import: "./react.mjs" },
    },
    peerDependencies: { vite: "^7.3.0 || ^8", typescript: "^5.9.0 || ^6 || ^7", react: "^19" },
    peerDependenciesMeta: { react: { optional: true } },
  }));
  await create({ cwd, file: resolve("dist/milk-vite.tgz"), gzip: true, portable: true, noMtime: true },
    ["package/package.json", "package/index.mjs", "package/index.d.mts", "package/react.mjs", "package/react.d.mts"]);
} finally {
  await rm(cwd, { recursive: true, force: true });
}
