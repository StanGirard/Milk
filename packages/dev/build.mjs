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
  const adapters = new Map([
    ["./composition/app.js", "local"],
    ["../data/index.js", "services"],
    ["../connections/index.js", "services"],
  ]);
  await build({
    entryPoints: { local: "apps/server/src/main.ts", sync: "packages/dev/src/sync.ts" },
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
  const html = await readFile("dist/web/index.html", "utf8");
  await writeFile(join(cwd, "dist/web/index.html"), html.replace("<body>", `<body>
    <aside style="position:fixed;bottom:0;right:0;z-index:2147483647;pointer-events:none;background:#332500;color:white;padding:4px 10px;font:13px sans-serif">Démo locale · Connexions simulées</aside>`));
  await create({
    cwd, file: resolve("dist/dev.tgz"), gzip: true, portable: true, noMtime: true,
  }, ["Dockerfile", "compose.yaml", "init-db.sql", "package.json", "package-lock.json", "apps", "dist"]);
}
