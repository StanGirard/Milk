import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { build as vite } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));

// Fonts reach the portal through a stylesheet, which renders no script.
export const contributes = (id, module) => module.renderedLength > 0 || /\/node_modules\/@fontsource(?:-variable)?\//.test(id);

// Match the browser and CLI builds without writing to dist. Count only modules
// that contribute output, not every file visited before tree shaking.
export async function bundles() {
  const paths = new Map();
  function add(id, target) {
    const path = id.replaceAll("\\", "/").match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)?.[1];
    if (!path) return;
    if (!paths.has(path)) paths.set(path, new Set());
    paths.get(path).add(target);
  }
  for (const target of ["cli", "sdk", "vite"]) {
    const node = target !== "sdk";
    const result = await build({
      absWorkingDir: root, entryPoints: [`packages/${target}/src/index.ts`],
      bundle: true, write: false, metafile: true,
      platform: node ? "node" : "browser", format: node ? "esm" : "iife",
      external: target === "vite" ? ["typescript", "vite"] : [],
      target: node ? "node22" : "esnext",
    });
    for (const output of Object.values(result.metafile.outputs)) {
      for (const [id, input] of Object.entries(output.inputs)) {
        if (input.bytesInOutput) add(id, target);
      }
    }
  }
  const portal = await vite({ root: root + "apps/control", logLevel: "error", build: { write: false } });
  for (const chunk of portal.output) {
    if (chunk.type !== "chunk") continue;
    for (const [id, module] of Object.entries(chunk.modules)) {
      if (contributes(id, module)) add(relative(root, id.replace(/^\0/, "")), "portal");
    }
  }
  return paths;
}

export function inventory({ packages }, shipped = new Map()) {
  const paths = Object.keys(packages).filter(Boolean).sort();
  if (!paths.length) throw new Error("Empty dependency lock");
  for (const path of shipped.keys()) {
    if (!Object.hasOwn(packages, path)) throw new Error("Missing lock entry: " + path);
  }
  return paths.map(path => {
    const pkg = packages[path];
    const name = pkg.name ?? path.split("node_modules/").at(-1);
    const license = typeof pkg.license === "string" ? pkg.license.trim() || null : null;
    return {
      path, name, version: pkg.version, license,
      missingLicense: !license || license === "UNLICENSED" || /^SEE LICENSE IN /i.test(license),
      source: `https://www.npmjs.com/package/${name}/v/${pkg.version}`,
      devOnly: !!pkg.dev, optional: !!pkg.optional, devOptional: !!pkg.devOptional,
      bundledIn: [...(shipped.get(path) ?? [])].sort(),
    };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lock = JSON.parse(readFileSync(root + "package-lock.json", "utf8"));
  const rows = inventory(lock, await bundles());
  console.log(JSON.stringify(rows, null, 2));
  if (rows.some(row => row.missingLicense)) process.exitCode = 1;
}
