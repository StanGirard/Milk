import assert from "node:assert/strict";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { setupStudio } from "./studio-fixture.js";

test("connected UI reads a draft, explores live data and links a personal file without exposing storage keys", async t => {
  const { page, post, shot } = await setupStudio(t);
  const encode = (value: unknown) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64");
  const manifest = { app: "gestion", frontend: "web", services: {
    storage: { visibility: "personal" }, database: { schema: "tables.yaml", seed: "preview.json" },
  } };
  const pageSource = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><script src="/sdk.js"></script>
    <style>
    body{font-family:system-ui;margin:0 auto;padding:10px;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));
      max-width:1100px;gap:14px;background:#f1eee8;--milk-accent:#14644d;--milk-surface:#fffdf9;--milk-radius:6px}
    ::part(title){font-family:Georgia,serif;font-weight:400;font-size:23px}
    milk-table{grid-column:1/-1}
    </style></head><body>
    <milk-metric table="dossiers" label="Honoraires" column="prix" operation="sum" period="7d" compare format="eur" live></milk-metric>
    <milk-trend table="dossiers" label="Derniers devis" column="prix" format="eur" live></milk-trend>
    <milk-table table="dossiers" label="Mes dossiers" columns="titre,prix" labels="Client|Montant" detail="auto" page-size="2" live></milk-table>
    <milk-documents upload selectable></milk-documents><div><button type="button" id="create">Nouveau</button>
    <output id="result"></output></div><script type="module">
    const result = document.querySelector("#result");
    document.querySelector("#create").onclick = async () => {
      const row = await milk.from("dossiers").insert({titre:"Juin",prix:140});
      if (row.error) result.textContent = row.error.code;
    };
    document.addEventListener("milk-row", event => result.textContent = event.detail.row.titre);
    document.addEventListener("milk-file", async event => {
      const row = await milk.from("dossiers").update({fichier:event.detail.id}).eq("titre","Tilleul");
      if (!row.error) result.textContent = "Lié à " + event.detail.name;
    });
    </script></body></html>`;
  const { revisionId } = await post("deploy", { manifest, mode: "draft", source: {
    "milk.yaml": encode(manifest), "web/index.html": encode(pageSource),
    "tables.yaml": encode({ tables: { dossiers: { visibility: "personal", columns: {
      titre: "text", prix: "number", description: "text", fichier: "text", details: "json",
    } } } }),
    "preview.json": encode({ dossiers: [
      { titre: "Tilleul", prix: 50, description: "<img src=x>" }, { titre: "Myrte", prix: 90 }, { titre: "Amandier", prix: 130 },
    ] }),
  }, assets: { "index.html": encode(pageSource) } });
  await page.goto("/apps/gestion/preview/" + revisionId);
  const frame = page.frameLocator("iframe");
  const metric = frame.locator("milk-metric"), trend = frame.locator("milk-trend");
  const grid = frame.locator("milk-table"), docs = frame.locator("milk-documents");
  await expect(metric.locator("strong")).toHaveText(/270,00\s*€/);
  await expect(metric).toContainText("Aucune valeur précédente");
  await expect(trend.getByRole("slider")).toHaveAttribute("aria-valuenow", "3");
  await trend.getByRole("slider").press("ArrowLeft");
  await expect(trend.getByRole("slider")).toHaveAttribute("aria-valuenow", "2");
  await expect(grid.locator("tbody tr")).toHaveCount(2);
  await expect(docs).toContainText("Aucun document");
  await shot("connected-desktop");
  await grid.getByRole("button", { name: "Montant" }).click();
  await expect(grid.locator("tbody tr").first()).toContainText("Tilleul");
  await grid.getByRole("button", { name: "Suivant" }).click();
  await expect(grid.locator("tbody tr")).toHaveCount(1);
  await expect(grid.locator("tbody")).toContainText("Amandier");
  const search = grid.getByRole("searchbox");
  await search.fill("til");
  const open = grid.getByRole("button", { name: /Ouvrir · Tilleul/ });
  await open.click();
  await expect(frame.locator("#result")).toHaveText("Tilleul");
  await expect(grid.locator("dd").first()).toHaveText("<img src=x>");
  await expect(grid.locator("dd img")).toHaveCount(0);
  await expect(grid.locator("dt")).toHaveCount(4);
  await grid.getByRole("button", { name: /Retour/ }).click();
  await expect(search).toHaveValue("til");
  await expect(open).toBeFocused();
  await search.fill("zzz");
  await expect(grid).toContainText("Aucune ligne trouvée");
  await search.fill("");
  await frame.getByRole("button", { name: "Nouveau" }).click();
  await expect(metric.locator("strong")).toHaveText(/410,00\s*€/);
  await expect(trend.getByRole("slider")).toHaveAttribute("aria-valuemax", "4");
  await trend.evaluate(node => { node.setAttribute("period", "30d"); node.setAttribute("operation", "sum"); });
  await expect(trend.locator("strong")).toHaveText(/410,00\s*€/);
  await docs.locator("input").setInputFiles({ name: "devis.txt", mimeType: "text/plain", buffer: Buffer.from("<b>Devis</b>") });
  await docs.getByRole("button", { name: "Importer" }).click();
  await docs.getByRole("button", { name: "Aperçu · devis.txt" }).click();
  await expect(docs.locator("pre")).toHaveText("<b>Devis</b>");
  await docs.getByRole("button", { name: "Choisir · devis.txt" }).click();
  await expect(frame.locator("#result")).toHaveText("Lié à devis.txt");
  await open.click();
  await expect(grid.locator("dl")).toContainText(/[0-9a-f]{8}-/);
  await grid.getByRole("button", { name: /Retour/ }).click();
  await expect(open).toBeVisible();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 840 });
    for (const block of [grid, metric, trend, docs]) {
      assert.ok(await block.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    }
    await shot("connected-" + width);
  }
  await docs.scrollIntoViewIfNeeded();
  await docs.evaluate(node => node.setAttribute("visibility", "team"));
  await expect(docs).toContainText("Import désactivé");
  await expect(docs.locator("input")).toBeDisabled();
  await expect(docs).not.toContainText("devis.txt");
  await grid.scrollIntoViewIfNeeded();
  await grid.evaluate(node => { node.setAttribute("columns", "auto"); node.removeAttribute("labels"); });
  await expect(grid.locator("th")).toHaveCount(5);
  await grid.evaluate(node => node.setAttribute("columns", "manquant"));
  await expect(grid).toContainText("indisponibles");
  await expect(grid.locator("tbody tr")).toHaveCount(0);
});
