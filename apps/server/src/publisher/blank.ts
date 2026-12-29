import { stringify } from "yaml";
import type { Manifest } from "../../../../packages/core/src/index.js";
import { validateArchive } from "./archive.js";

// A script-free first page works in the visual editor as soon as the draft
// opens. Its title is text, never markup or a path supplied by the user.
export function blank(slug: string, title: string) {
  const name = title.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const manifest: Manifest = { app: slug, name: title, frontend: "web" };
  const page = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${name}</title>
  <link rel="stylesheet" href="./style.css">
  <script src="/sdk.js"></script>
</head>
<body>
  <main>
    <p>01 / Accueil</p>
    <h1>${name}</h1>
    <p>Bienvenue dans votre application.</p>
  </main>
</body>
</html>
`;
  const css = `* { box-sizing: border-box; }
body {
  margin: 0;
  background: #f7f9ff;
  color: #142144;
  font: 1.15rem/1.5 system-ui, sans-serif;
}
main { width: min(90%, 54rem); margin: 12vh auto; border-top: 2px solid #2853dc; }
h1 { font-size: clamp(2.5rem, 8vw, 6rem); line-height: 1.05; letter-spacing: -.055em; overflow-wrap: anywhere; }
p:first-child { color: #2853dc; font-weight: 650; }
`;
  const assets = { "index.html": Buffer.from(page).toString("base64"), "style.css": Buffer.from(css).toString("base64") };
  return validateArchive({ manifest, assets, mode: "draft", source: {
    "milk.yaml": Buffer.from(stringify(manifest)).toString("base64"),
    "web/index.html": assets["index.html"], "web/style.css": assets["style.css"],
  } });
}
