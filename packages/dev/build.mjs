import { copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { create } from "tar";

// The production Docker build includes packages/ but not ops/. Never
// recurse over dist/ (it can already contain a previous CLI download).
export async function bundleDev(cwd) {
  await cp("packages/dev/docker", cwd, { recursive: true });
  for (const file of ["package.json", "package-lock.json", "apps/server/migrations/001_metadata.sql", "dist/sdk.js"]) {
    await mkdir(join(cwd, file, ".."), { recursive: true });
    await copyFile(file, join(cwd, file));
  }
  await build({
    entryPoints: ["packages/dev/src/local.ts", "packages/dev/src/sync.ts"],
    outdir: join(cwd, "dist"), outExtension: { ".js": ".mjs" },
    bundle: true, packages: "external", platform: "node", target: "node22", format: "esm",
  });
  await cp("dist/web/assets", join(cwd, "dist/web/assets"), { recursive: true });
  const html = await readFile("dist/web/index.html", "utf8");
  await writeFile(join(cwd, "dist/web/index.html"), html.replace("<body>", `<body>
    <aside style="position:fixed;bottom:0;right:0;z-index:2147483647;pointer-events:none;background:#332500;color:white;padding:4px 10px;font:13px sans-serif">Démo locale · Connexions simulées</aside>`));
  await create({
    cwd, file: resolve("dist/dev.tgz"), gzip: true, portable: true, noMtime: true,
  }, ["Dockerfile", "compose.yaml", "init-db.sql", "package.json", "package-lock.json", "apps", "dist"]);
}
