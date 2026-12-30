import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { extract } from "tar";
import { setupStudio } from "../e2e/studio-fixture.js";

test("the packaged Vite kit checks sources, serves a typed draft and refuses a stale build", async t => {
  // Resolve Vite and TS from the locked root. Use exactly the two tarballs
  // an agent would download, without installing anything from the network.
  const dir = mkdtempSync(resolve("node_modules/.milk-vite-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "carnet");
  const unpack = async (file: string, cwd: string) => {
    mkdirSync(cwd, { recursive: true });
    await extract({ file: resolve("dist", file), strict: true, cwd, strip: 1 });
  };
  await unpack("milk-cli.tgz", dir);
  function run(cwd: string, args: string[], ok = true) {
    const result = spawnSync(process.execPath, args, { cwd, encoding: "utf8", timeout: 60000,
      env: { ...process.env, MILK_TOKEN: "", MILK_ORIGIN: "https://milk.example.org", NO_COLOR: "1" } });
    const output = result.stdout + result.stderr;
    assert.equal(result.status === 0, ok, output.slice(0, 2500));
    return output;
  }
  const cli = join(dir, "cli.mjs");
  const build = (ok = true) => run(project, [resolve("node_modules/vite/bin/vite.js"), "build"], ok);
  const read = (file: string) => readFileSync(join(project, file), "utf8");
  const write = (file: string, contents: string) => writeFileSync(join(project, file), contents);
  run(dir, [cli, "init", "carnet", "--vite", "--registry", "--origin", "https://milk.example.org", "--json"]);
  assert.equal(JSON.parse(read("package.json")).devDependencies["@milk/vite"], "https://milk.example.org/downloads/milk-vite.tgz");
  assert.equal(JSON.parse(read("components.json")).registries["@milk"], "https://milk.example.org/r/{name}.json");
  await unpack("milk-vite.tgz", join(project, "node_modules/@milk/vite"));
  build();
  run(project, [cli, "check", "--strict", "--json"]);
  const html = read("dist/index.html");
  assert.equal(html.match(/\/sdk\.js/g)?.length, 1);
  assert.match(html, /src="\.\/assets\//);
  const main = read("src/main.ts");
  write("src/main.ts", main.replace('from("notes")', 'from("wrong")'));
  assert.match(run(project, [cli, "check", "--json"], false), /BUILD_REQUIRED/);
  assert.match(build(false), /main\.ts.*TS2345/);
  write("src/main.ts", main);
  assert.match(run(project, [cli, "deploy", "--dry-run", "--json"], false), /BUILD_REQUIRED/);
  write("src/wrong.js", 'if (false) milk.secrets.get("test")');
  write("src/main.ts", main + '\nimport "./wrong.js";\n');
  assert.match(build(false), /SECRET_ACCESS/);
  rmSync(join(project, "src/wrong.js"));
  write("vite.config.ts", read("vite.config.ts").replace("milk()", 'milk({ blocks: ["brief"] })'));
  write("src/main.ts", main + `
import { brief } from "./milk-ui/brief.js";
import "./milk-ui/brief.css";
document.querySelector("main")!.append(brief([]));`);
  write("milk/schema.ts", read("milk/schema.ts").replace('texte: "text"', 'texte: "text", numero: "number"'));
  build();
  assert.match(read("milk/client.ts"), /numero/);
  assert.match(read("src/milk-ui/deadlines.js"), /function deadlines/);
  const custom = read("src/milk-ui/brief.js").replace("Le Brief", "Ma revue");
  write("src/milk-ui/brief.js", custom);
  build();
  assert.equal(read("src/milk-ui/brief.js"), custom);
  run(project, [cli, "deploy", "--dry-run", "--artifact", "--json"]);
  const payload = JSON.parse(read(".milk/artifact.json"));
  assert.ok(!Object.keys(payload.source).some(key => key.startsWith(".milk/")));
  write("dist/index.html", read("dist/index.html") + "<!-- changed -->");
  assert.match(run(project, [cli, "check", "--json"], false), /BUILD_REQUIRED/);
  const { page, post } = await setupStudio(t);
  const { revisionId } = await post("deploy", { ...payload, mode: "draft" });
  await page.goto("/apps/carnet/preview/" + revisionId);
  const app = page.frameLocator("iframe");
  await expect(app.getByRole("heading", { name: "Ma revue" })).toBeVisible();
  await app.getByLabel("Sujet", { exact: true }).fill("Couleurs");
  await app.getByLabel("Note", { exact: true }).fill("Bleu de Prusse");
  await app.getByRole("button", { name: "Enregistrer" }).click();
  await expect(app.getByRole("status").filter({ hasText: "Note enregistrée." })).toBeVisible();
  await app.getByRole("button", { name: /Ouvrir · Couleurs/ }).click();
  await expect(app.locator("milk-table")).toContainText("Bleu de Prusse");

  // Adopt the same distributed plugin from React 19. Check native custom
  // events, slots, CSS classes and a real private upload through the player.
  rmSync(join(project, ".milk/artifact.json"));
  rmSync(join(project, "src/main.ts"));
  write("vite.config.ts", 'import react from "@vitejs/plugin-react";\n' + read("vite.config.ts").replace("plugins: [", "plugins: [react(), "));
  const config = JSON.parse(read("tsconfig.json"));
  config.compilerOptions.jsx = "react-jsx";
  write("tsconfig.json", JSON.stringify(config));
  write("milk.yaml", read("milk.yaml").replace("app: carnet", "app: carnet-react")
    .replace("  database:", '  storage: { visibility: personal }\n  jobs:\n    daily: { cron: "0 9 * * *", action: { type: insert, table: reports, values: { total: 3 } } }\n  database:')
    .replace("schema: milk/schema.ts", "schema: milk/schema.ts\n    seed: milk/seed.json"));
  write("milk/seed.json", JSON.stringify({ notes: [{ sujet: "Papier", texte: "Mat", numero: 1 }] }));
  write("milk/schema.ts", read("milk/schema.ts").replace("    notes:", '    reports: { visibility: "report", columns: { total: "number" } },\n    notes:'));
  write("index.html", '<!doctype html><html lang="fr"><head><title>Carnet</title></head><body>' +
    '<div id="root"></div><script type="module" src="./src/main.tsx"></script></body></html>');
  const jsx = `import { createRoot } from "react-dom/client";
import { useState } from "react";
import { MilkTable, MilkDocuments, MilkTrend, MilkMetric } from "@milk/vite/react";
function App() {
  const [picked, show] = useState("");
  return <main>
    <output id="result">{picked}</output>
    <MilkTable className="notes" table="notes" columns="sujet" pageSize={6} live
      onRow={e => show(String(e.detail.row.sujet))}><button type="button" slot="actions">Mes actions</button></MilkTable>
    <MilkMetric operation="count" table="notes" live />
    <MilkTrend column="numero" table="notes" />
    <MilkMetric table="reports" column="total" operation="latest" job="daily" staleAfter={90} live={false} />
    <MilkTrend table="reports" column="total" job="daily" staleAfter={120} />
    <MilkDocuments upload onFile={e => show(e.detail.name)} onUpload={e => show(e.detail.type)} />
  </main>;
}
createRoot(document.getElementById("root")!).render(<App/>);`;
  write("src/main.tsx", jsx.replace('operation="count"', 'operation="sum"'));
  assert.match(build(false), /main.tsx.*TS\d+/);
  write("src/main.tsx", jsx);
  build();
  run(project, [cli, "deploy", "--dry-run", "--artifact", "--json"]);
  const react = JSON.parse(read(".milk/artifact.json"));
  const draft = await post("deploy", { ...react, mode: "draft" });
  await page.goto("/apps/carnet-react/preview/" + draft.revisionId);
  await expect(app.getByRole("button", { name: "Mes actions" })).toBeVisible();
  await expect(app.locator("milk-table.notes")).toHaveAttribute("page-size", "6");
  await expect(app.locator('milk-metric[table="notes"] strong')).toHaveText("1");
  await expect(app.locator("milk-metric[job=daily]")).toHaveAttribute("live", "false");
  await expect(app.locator("milk-metric[job=daily]")).toHaveAttribute("stale-after", "90");
  await expect(app.locator("milk-trend[job=daily]")).toHaveAttribute("stale-after", "120");
  await app.getByRole("button", { name: /Ouvrir · Papier/ }).click();
  await expect(app.locator("#result")).toHaveText("Papier");
  const docs = app.locator("milk-documents");
  await docs.scrollIntoViewIfNeeded();
  await expect(docs.locator("input")).toBeEnabled();
  await docs.locator("input").setInputFiles({ name: "test.txt", mimeType: "text/plain", buffer: Buffer.from("Lettre") });
  await docs.getByRole("button", { name: "Importer" }).click();
  await expect(app.locator("#result")).toHaveText("text/plain");
  await docs.getByRole("button", { name: /Choisir · test/ }).click();
  await expect(app.locator("#result")).toHaveText("test.txt");
});
