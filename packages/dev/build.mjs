import { copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { build } from "esbuild";
import { kitDefine } from "../../scripts/kit.mjs";
import { create } from "tar";
import { starterFiles } from "../../scripts/starters.mjs";
import { buildGallery, buildRegistry } from "../../examples/registry/build.mjs";

// The production Docker build includes packages/ but not ops/. Never
// recurse over dist/ (it can already contain a previous CLI download).
export async function bundleDev(cwd) {
  await mkdir(cwd);
  for (const file of ["Dockerfile", "compose.yaml", "init-db.sql"]) {
    await copyFile(join("packages/dev/docker", file), join(cwd, file));
  }
  for (const file of ["package.json", "package-lock.json", "apps/server/migrations/001_metadata.sql", "dist/sdk.js", "dist/share-font.woff2", "dist/milk-vite.tgz"]) {
    await mkdir(dirname(join(cwd, file)), { recursive: true });
    await copyFile(file, join(cwd, file));
  }
  const adapters = new Map([
    ["./composition/app.js", "local"],
    ["../data/index.js", "services"],
    ["../connections/index.js", "services"],
    ["../services/index.js", "app-services"],
  ]);
  await build({
    define: kitDefine(),
    entryPoints: {
      local: "apps/server/src/main.ts", sync: "packages/dev/src/sync.ts",
      "script-worker": "apps/server/src/jobs/script-worker.ts",
    },
    // Keep production middleware and startup intact. Substitute dependencies
    // only at the composition boundary and fail closed if it changes.
    plugins: [{ name: "local-services", setup(builder) {
      builder.onResolve({ filter: /\.js$/ }, ({ path, importer }) => {
        const target = adapters.get(path);
        if (!target || importer !== resolve("apps/server/src",
          target === "local" ? "main.ts" : "composition/app.ts")) return;
        adapters.delete(path);
        return { path: resolve("packages/dev/src/" + target + ".ts") };
      });
    } }],
    outdir: join(cwd, "dist"), outExtension: { ".js": ".mjs" },
    bundle: true, packages: "external", platform: "node", target: "node22", format: "esm",
  });
  if (adapters.size) throw Error("Missing local service adapters");
  await cp("dist/web/assets", join(cwd, "dist/web/assets"), { recursive: true });
  await mkdir(join(cwd, "dist/starters"), { recursive: true });
  for (const file of starterFiles) await copyFile(join("dist/starters", file), join(cwd, "dist/starters", file));
  await buildRegistry(join(cwd, "dist/registry"));
  await buildGallery(join(cwd, "dist/web/registry"));
  const html = await readFile("dist/web/index.html", "utf8");
  await writeFile(join(cwd, "dist/web/index.html"), html.replace("<body>", `<body>
    <style>body .milk-player{height:calc(100dvh - 24px)}</style>
    <aside id="milk-local-environment" style="height:24px;box-sizing:border-box;text-align:center;background:#332500;color:white;padding:4px 10px;font:13px sans-serif">Démo locale · Données fictives</aside>`));
  await create({
    cwd, file: resolve("dist/dev.tgz"), gzip: true, portable: true, noMtime: true,
  }, ["Dockerfile", "compose.yaml", "init-db.sql", "package.json", "package-lock.json", "apps", "dist"]);
}
