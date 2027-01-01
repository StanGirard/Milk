import { execFileSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { build } from "esbuild";
import { esbuildNotices, notices, portalNotices } from "./notices.mjs";
import { kitDefine } from "./kit.mjs";
import { buildStarters } from "./starters.mjs";

if (existsSync("examples/pistes/milk.yaml")) {
  await buildStarters();
  execFileSync(process.execPath, ["--import", "tsx", "scripts/check-starters.mjs"], { stdio: "inherit" });
}

for (const [entry, name] of [
  ["apps/server/src/main.ts", "server"],
  ["apps/server/src/jobs/script-worker.ts", "script-worker"],
  ["packages/cli/src/index.ts", "cli"],
]) {
  if (!existsSync(entry)) continue;
  await build({
    entryPoints: [entry],
    define: name === "script-worker" ? {} : kitDefine(),
    outfile: `dist/${name}.mjs`,
    bundle: true,
    packages: "external",
    footer: { js: notices() },
    platform: "node",
    target: "node22",
    format: "esm",
  });
}

// The link preview renderer also runs in images without system fonts.
if (existsSync("apps/server/src/runtime/share-card.ts")) {
  copyFileSync("node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2", "dist/share-font.woff2");
}

// The SDK entry installs window.milk itself, or exports it as default or milk.
const sdk = "packages/sdk/src/index.ts";
if (existsSync(sdk)) {
  const { metafile } = await build({
    metafile: true,
    stdin: {
      contents: `import * as sdk from "./${sdk}";
        window.milk = Reflect.get(sdk, "default") ?? Reflect.get(sdk, "milk") ?? window.milk;
        if (!window.milk) throw new Error("Missing Milk SDK");`,
      resolveDir: process.cwd(),
    },
    outfile: "dist/sdk.js",
    bundle: true,
    minify: true,
    platform: "browser",
    format: "iife",
  });
  appendFileSync("dist/sdk.js", esbuildNotices(metafile, "sdk"));
}

// The server sends these copies to the browsers that accept them.
const packed = {
  name: "packed-assets",
  writeBundle({ dir }, files) {
    for (const name of Object.keys(files)) {
      if (!/^assets\/.*\.(js|css|svg)$/.test(name)) continue;
      const file = join(dir, name);
      writeFileSync(file + ".br", brotliCompressSync(readFileSync(file)));
    }
  },
};

if (existsSync("apps/control/index.html")) {
  const { build: viteBuild } = await import("vite");
  const { output } = await viteBuild({
    root: "apps/control",
    plugins: [portalNotices, packed],
    build: {
      outDir: resolve("dist/web"), emptyOutDir: true,
      // Reuse the renderer through portal updates. A shared icon file also
      // avoids dozens of requests and duplicate notices in lazy pages.
      rollupOptions: {
        output: {
          manualChunks(id) {
            // The CSP-safe Zod configuration must run before ANY schema is
            // constructed, even if a lazy page shares one with the player.
            if (id.includes("/node_modules/zod/") || id.endsWith("/apps/control/src/policy.ts")) return "zod";
            if (id.includes("/node_modules/lucide-react/")) return "icons";
            if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(id)) return "react";
          },
        },
      },
    },
  });
  if (existsSync("apps/control/src/home/index.tsx")) {
    const { prerenderHome } = await import("./prerender-home.mjs");
    await prerenderHome(output);
  }
}

for (const script of ["packages/vite/build.mjs", "packages/cli/build.mjs", "examples/registry/build.mjs"]) {
  if (existsSync(script)) execFileSync(process.execPath, [script], { stdio: "inherit" });
}
