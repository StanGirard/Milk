import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { build } from "vite";

// Use the browser component and Vite's hashed asset paths, without shipping
// React on the server. The installation origin is only known at runtime.
export async function prerenderHome(output) {
  const entry = resolve("apps/control/src/home/index.tsx");
  const chunk = output.find(part => part.type === "chunk" && part.facadeModuleId === entry);
  const styles = [...chunk.viteMetadata.importedCss];
  const dir = mkdtempSync(resolve("dist/home-"));
  try {
    await build({
      root: "apps/control",
      build: {
        ssr: entry, outDir: dir, emptyOutDir: false, copyPublicDir: false,
        rollupOptions: { output: { entryFileNames: "home.mjs" } },
      },
    });
    const { default: Home } = await import(pathToFileURL(join(dir, "home.mjs")));
    const rendered = renderToString(createElement("div", { id: "root", "data-home": "" },
      createElement(Home, { origin: "__MILK_ORIGIN__" })));
    // React hoists the title and any resource hints before the root.
    const start = rendered.indexOf('<div id="root"');
    const template = readFileSync("dist/web/index.html", "utf8");
    const root = '<div id="root"></div>';
    if (start < 0 || !template.includes(root) || !styles.length) throw Error("Incomplete Milk home template");
    const head = [
      rendered.slice(0, start),
      '<link rel="canonical" href="__MILK_ORIGIN__/" />',
      '<meta property="og:url" content="__MILK_ORIGIN__/" />',
      '<meta property="og:image" content="__MILK_ORIGIN__/preview.jpg" />',
      '<meta name="twitter:image" content="__MILK_ORIGIN__/preview.jpg" />',
      ...styles.map(file => `<link rel="stylesheet" crossorigin href="/${file}">`),
      `<link rel="modulepreload" crossorigin href="/${chunk.fileName}">`,
    ];
    writeFileSync("dist/web/home.html", template
      .replace("</head>", () => "  " + head.join("\n    ") + "\n  </head>")
      .replace(/\s*<noscript>[^<]*<\/noscript>/, "")
      .replace(root, () => rendered.slice(start)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
