import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

// Keep the source list explicit. No local settings, browser artifacts or
// credentials from a developer's example directory can join the distribution.
const files = {
  dossiers: ["style.css", "milk-ui/record-form.js", "milk-ui/record-form.css", "milk-ui/LICENSE.txt"],
  tresorerie: ["balance.js", "chart.js", "delivery.js", "style.css"],
  comptoir: ["comparison.js", "comparison.css", "ledger.js", "format.js", "report.js", "style.css"],
  conges: ["holidays.js", "style.css"],
  dejeuner: ["style.css"],
  stock: ["style.css"],
  pistes: ["bloom.svg", "phase.svg", "resonances.svg", "style.css"],
  signal: ["chart.js", "measurements.js", "style.css", "wave.svg"],
  "point-du-matin": ["brief.css", "brief.js", "dawn.svg", "deadlines.js", "triage.css", "triage.js"],
};

export const starterFiles = Object.keys(files).map(slug => slug + ".json");

export async function buildStarters() {
  await mkdir("dist/starters", { recursive: true });
  for (const [slug, assets] of Object.entries(files)) {
    const source = {};
    for (const file of [
      "milk.yaml", "DESIGN.md", "browser.spec.mjs",
      ...(slug === "dossiers" ? ["milk/schema.ts", "milk/seed.json"] : ["milk/schema.yaml"]),
      ...(slug === "tresorerie" ? ["milk/fixtures.json", "balance.test.mjs"] : []),
      ...(slug === "point-du-matin" ? ["deadlines.test.mjs"] : []),
      ...["index.html", "app.js", ...assets].map(name => "web/" + name),
    ]) {
      const path = resolve("examples", slug, file);
      if (await realpath(path) !== path) throw new Error("Unexpected link in starter " + slug);
      source[file] = await readFile(path, "base64");
    }
    await writeFile("dist/starters/" + slug + ".json", JSON.stringify(source));
  }
}
