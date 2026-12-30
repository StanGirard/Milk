import assert from "node:assert/strict";
import { test } from "node:test";
import { expect, type Page } from "@playwright/test";
import { setupStudio } from "./studio-fixture.js";

async function openEditor(page: Page) {
  const menu = page.getByRole("button", { name: "Avancé", exact: true });
  if (await menu.getAttribute("aria-expanded") === "false") await menu.click();
  await page.getByRole("button", { name: "Éditeur", exact: true }).click();
}

test("manual Studio editing follows the selected revision, isolates the canvas and only writes drafts", async t => {
  const { page, modal, shot, post } = await setupStudio(t);
  const first = await post("starters", { template: "comptoir", slug: "boutique", mode: "draft" });
  const second = await post("apps/boutique/drafts", { revisionId: first.revisionId, version: 0, storage: { visibility: "team" } });
  assert.notEqual(first.revisionId, second.revisionId);
  await page.goto("/apps/boutique/preview/" + first.revisionId);
  await page.getByRole("link", { name: /^Réglages de/ }).click();
  await expect(page.getByLabel("Révision de travail")).toHaveValue(first.revisionId);
  await openEditor(page);
  const sheet = page.getByRole("dialog", { name: "Modifier l’application" });
  const button = (name: string) => sheet.getByRole("button", { name, exact: true });
  const field = (name: string) => sheet.getByLabel(name, { exact: true });
  const mock = page.frameLocator('iframe[title="Maquette de l’application"]');
  const title = mock.locator("h1");
  await expect(title).toHaveText("Activité des ventes");
  await expect(sheet).toContainText(first.revisionId.slice(0, 8));
  await expect(button("Enregistrer un brouillon")).toBeDisabled();
  await shot("editor-visual");
  await mock.locator("#new").click();
  await expect(field("Texte")).toHaveValue("Nouvelle vente");
  await title.click();
  const heading = "Équipe <Nord> & Sud";
  await field("Texte").fill(heading);
  await expect(title).toHaveText(heading);
  const canLeave = () => page.evaluate(() => dispatchEvent(new Event("beforeunload", { cancelable: true })));
  assert.equal(await canLeave(), false);
  await button("Appliquer #214ec9").click();
  await expect(title).toHaveCSS("color", "rgb(33, 78, 201)");
  const size = Number(await field("Taille en pixels").inputValue());
  await button("Augmenter · Taille").click();
  await expect(title).toHaveCSS("font-size", size + 1 + "px");
  await page.keyboard.press("Control+z");
  await expect(title).toHaveCSS("font-size", size + "px");
  await button("Rétablir la modification").click();
  await expect(title).toHaveCSS("font-size", size + 1 + "px");
  await button("Palette").click();
  await field("Couleur #424fce").fill("#8d3670");
  await expect(mock.locator("html")).toHaveCSS("--accent", "#8d3670");
  await button("Format téléphone").click();
  await shot("editor-palette");
  await button("Élément").click();
  await button("Voir dans le fichier HTML").click();
  const html = field("Source de web/index.html");
  await expect(html).toHaveValue(/Équipe &lt;Nord&gt; &amp; Sud/);
  assert.equal(await html.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd)),
    "Équipe &lt;Nord&gt; &amp; Sud");
  await html.press("Control+f");
  await field("Texte à rechercher").fill("Équipe");
  await button("Résultat suivant").click();
  assert.equal(await html.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd)), "Équipe");
  await shot("editor-files");
  await page.keyboard.press("Escape");
  await expect(field("Texte à rechercher")).toBeHidden();
  await page.keyboard.press("Escape");
  const quit = page.getByRole("dialog", { name: "Quitter l’éditeur ?" });
  await expect(quit).toBeVisible();
  await quit.getByRole("button", { name: "Continuer à modifier" }).click();
  await expect(sheet).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  await field("Fichier ouvert").selectOption("milk.yaml");
  const yaml = field("Source de milk.yaml");
  const original = await yaml.inputValue();
  await yaml.fill("app: [");
  await button("Enregistrer un brouillon").click();
  await expect(sheet.getByRole("alert")).toContainText("Vérifiez milk.yaml");
  await expect(yaml).toHaveValue("app: [");
  await shot("editor-invalid-mobile");
  await button("Rétablir le fichier").click();
  await expect(yaml).toHaveValue(original);
  await yaml.fill("# Entre collègues\n" + original);
  await button("Visuel").click();
  await expect(title).toHaveText(heading);
  await shot("editor-visual-mobile");
  await page.setViewportSize({ width: 320, height: 640 });
  await shot("editor-compact");
  const editing = page.waitForResponse(response => response.url().endsWith("/api/apps/boutique/edits"));
  await button("Enregistrer un brouillon").click();
  const response = await editing;
  assert.equal(response.status(), 200);
  const input = response.request().postDataJSON();
  assert.equal(input.revisionId, first.revisionId);
  assert.equal(input.version, 0);
  assert.deepEqual(Object.keys(input.files).sort(), ["milk.yaml", "web/index.html", "web/style.css"]);
  const saved = await response.json();
  assert.equal(saved.preview, true);
  assert.equal(saved.version, 0);
  await expect(sheet.getByRole("heading", { name: "Brouillon enregistré" })).toBeVisible();
  await shot("editor-saved-mobile");
  assert.equal(await canLeave(), true);
  const testing = page.context().waitForEvent("page");
  await sheet.getByRole("link", { name: "Essayer le brouillon" }).click();
  const preview = await testing;
  const actual = preview.frameLocator("iframe");
  await expect(actual.locator("h1")).toHaveText(heading);
  await expect(actual.locator("h1")).toHaveCSS("color", "rgb(33, 78, 201)");
  await expect(actual.locator("html")).toHaveCSS("--accent", "#8d3670");
  await expect(actual.locator("#new")).toBeEnabled();
  await preview.close();
  await button("Examiner le brouillon").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByLabel("Révision de travail")).toHaveValue(saved.revisionId);
  await page.setViewportSize({ width: 1360, height: 900 });
  await openEditor(page);
  await expect(title).toHaveText(heading);
  await expect(button("Enregistrer un brouillon")).toBeDisabled();
  await button("Fermer l’éditeur").click();
  await expect(sheet).toHaveCount(0);

  // Author-provided scripts and resources belong only to the actual draft.
  const encode = (value: string) => Buffer.from(value).toString("base64");
  const demo = { app: "revue", name: "Revue", frontend: "web" };
  const pageSource = encode('<!doctype html><style>body{background-image:url("./editor-example.png")}milk-exchange[name=ventes]{display:block;grid-column:2}</style>' +
    '<h1>Maquette</h1><img src="./editor-example.png"><script>document.querySelector("h1").textContent="Active"</script>' +
    '<milk-exchange name="ventes" data-label="Ventes &amp; achats"><script type="module"></script></milk-exchange>');
  await post("deploy", { manifest: demo, mode: "draft", source: {
    "milk.yaml": encode(JSON.stringify(demo)), "web/index.html": pageSource,
  }, assets: { "index.html": pageSource } });
  const requested: string[] = [];
  page.on("request", item => { if (item.url().includes("editor-example")) requested.push(item.url()); });
  await page.goto("/studio/revue#editeur");
  await expect(title).toHaveText("Maquette");
  await expect(mock.locator("script,img[src]")).toHaveCount(0);
  await expect(mock.getByText("Ventes & achats")).toBeVisible();
  await expect(mock.locator("milk-exchange")).toHaveCSS("grid-column-start", "2");
  assert.equal(await mock.locator("milk-exchange").evaluate(el => getComputedStyle(el, "::after").display), "block");
  await field("Texte").fill("Revue de projet");
  await page.evaluate(() => { location.hash = "versions"; });
  await expect(quit).toBeVisible();
  await quit.getByRole("button", { name: "Continuer à modifier" }).click();
  await expect(title).toHaveText("Revue de projet");
  assert.deepEqual(requested, []);
  await button("Fermer l’éditeur").click();
  await quit.getByRole("button", { name: "Quitter sans enregistrer" }).click();
  await expect(sheet).toHaveCount(0);

  await openEditor(page);
  await expect(title).toHaveText("Maquette");
  await button("Fichiers").click();
  await html.fill("<h1>Revue du matin</h1><script>const titre = ;</script>");
  await button("Enregistrer un brouillon").click();
  await expect(sheet.getByRole("heading", { name: "À corriger avant publication" })).toBeVisible();
  await expect(sheet).toContainText("index.html · ligne 1");
  await sheet.getByRole("link", { name: "Continuer à modifier" }).click();
  await expect(title).toHaveText("Revue du matin");
  await expect(button("Enregistrer un brouillon")).toBeDisabled();
  await button("Fermer l’éditeur").click();
  await expect(sheet).toHaveCount(0);

  // The bundle has no matching source. Its server settings remain editable
  // and a concurrent publication must preserve the user's local text.
  const compiled = { app: "agenda", name: "Agenda", frontend: "dist/" };
  const manifest = JSON.stringify(compiled);
  const draft = await post("deploy", { manifest: compiled, mode: "draft", source: {
    "milk.yaml": encode(manifest), "src/app.ts": encode('export const title = "Planning";'),
  }, assets: { "index.html": encode("<h1>Planning</h1>") } });
  await page.goto("/studio/agenda#editeur");
  await expect(yaml).toHaveValue(manifest);
  await expect(button("Visuel")).toHaveCount(0);
  await sheet.getByRole("button", { name: /src\/app\.ts/ }).click();
  await expect(field("Source de src/app.ts")).toHaveAttribute("readonly", "");
  await sheet.getByRole("button", { name: "milk.yaml" }).click();
  const local = "# En cours\n" + manifest;
  await yaml.fill(local);
  await post("revisions/" + draft.revisionId + "/promote", { version: 0 });
  await yaml.press("Control+s");
  await expect(sheet.getByRole("alert")).toContainText("La version a changé");
  await expect(yaml).toHaveValue(local);
  await button("Fermer l’éditeur").click();
  await quit.getByRole("button", { name: "Quitter sans enregistrer" }).click();
  await expect(sheet).toHaveCount(0);
});


test("draw a curve without code, edit and undo it, then read the selected draft's real rows on a phone", async t => {
  const { page, post, shot, mobile, review } = await setupStudio(t);
  const base = await post("starters", { template: "comptoir", slug: "courbes", mode: "draft" });
  const next = await post("apps/courbes/drafts", { version: 0, revisionId: base.revisionId, schemaChange: {
    type: "createTable", table: "bilans", visibility: "team", columns: { total: "number", note: "text" }, examples: true,
  } });
  await page.goto("/studio/courbes?revision=" + next.revisionId + "#versions");
  await openEditor(page);
  const sheet = page.getByRole("dialog", { name: "Modifier l’application" });
  const button = (name: string) => sheet.getByRole("button", { name, exact: true });
  const mock = page.frameLocator('iframe[title="Maquette de l’application"]');
  await sheet.getByLabel("Texte", { exact: true }).fill("Suivi de la boutique");
  await button("Courbes").click();
  await sheet.getByLabel("Table des mesures").selectOption("bilans");
  await expect(sheet.getByLabel("Colonne numérique").locator("option")).toHaveCount(1);
  await sheet.getByLabel("Format de la valeur").selectOption("cents");
  await sheet.getByLabel("Titre du graphique").fill('Évolution & "suivi" <2026>');
  await button("Vert").click();
  await shot("editor-curve-form");
  await button("Ajouter la courbe").click();
  const card = mock.locator('milk-trend[data-milk-plot][table="bilans"]');
  await expect(card.locator("h2")).toHaveText('Évolution & "suivi" <2026>');
  await expect(card.getByRole("status")).toContainText("fictives");
  await expect(mock.locator("h1")).toHaveText("Suivi de la boutique");
  await shot("editor-curve");
  await sheet.getByLabel("Titre du graphique").fill("Évolution des ventes");
  await button("Appliquer les réglages").click();
  await expect(card.locator("h2")).toHaveText("Évolution des ventes");
  await button("Retirer la courbe").click();
  await expect(card).toHaveCount(0);
  await button("Annuler la modification").click();
  await expect(card.locator("h2")).toHaveText("Évolution des ventes");
  // A preceding text edit moves source offsets. Clicking the curve still
  // finds that exact element before saving the two changes together.
  await mock.locator("h1").click();
  await sheet.getByLabel("Texte", { exact: true }).fill("Le suivi de la boutique");
  await card.locator("h2").click();
  await expect(button("Courbes")).toHaveAttribute("aria-pressed", "true");
  // Select a second plot, switch tools and return. A stale canvas click
  // must not change the chart we are about to rename or remove.
  const charts = sheet.getByLabel("Graphique de la maquette");
  const caption = sheet.getByLabel("Titre du graphique");
  await charts.selectOption("");
  await caption.fill("Activité du jour");
  await sheet.getByLabel("Emplacement").selectOption("top");
  await button("Ajouter la courbe").click();
  const selected = mock.locator("milk-trend[data-milk-selection] h2");
  await expect(selected).toHaveText("Activité du jour");
  await selected.click();
  await charts.selectOption({ label: "Évolution des ventes" });
  await button("Palette").click();
  await button("Courbes").click();
  await expect(caption).toHaveValue("Évolution des ventes");
  await expect(selected).toHaveText("Évolution des ventes");
  await charts.selectOption({ label: "Activité du jour" });
  await button("Retirer la courbe").click();
  await expect(mock.locator("milk-trend")).toHaveCount(1);
  await page.setViewportSize(mobile);
  await expect(sheet.getByLabel("Titre du graphique")).toHaveValue("Évolution des ventes");
  await expect(card.locator("polyline")).toBeInViewport();
  await shot("editor-curve-mobile");
  const save = page.waitForResponse(r => r.url().endsWith("/api/apps/courbes/edits"));
  await button("Enregistrer un brouillon").click();
  const result = await save;
  assert.equal(result.status(), 200);
  const { revisionId } = await result.json();
  const revision = await review(revisionId, "courbes");
  assert.deepEqual(revision.diagnostics.filter(d => d.severity === "error"), []);
  await page.goto("/apps/courbes/preview/" + revisionId);
  const app = page.frameLocator("iframe");
  const trend = app.locator("milk-trend");
  await expect(app.locator("h1")).toHaveText("Le suivi de la boutique");
  await trend.scrollIntoViewIfNeeded();
  await expect(trend.getByRole("heading")).toHaveText("Évolution des ventes");
  await expect(trend.locator("strong")).toHaveText(/0,[123]0\s*€/);
  await expect(trend.locator("polyline")).toHaveAttribute("points", /^0\.00,\S+ 200\.00,\S+ 400\.00,\S+$/);
  await trend.locator("summary").click();
  await expect(trend.locator("tbody tr")).toHaveCount(3);
  await trend.getByRole("button", { name: "Actualiser" }).click();
  await expect(trend.getByRole("button", { name: "Actualiser" })).toBeEnabled();
  await expect(trend.locator("tbody")).toContainText("0,20");
  await trend.scrollIntoViewIfNeeded();
  await shot("editor-curve-preview");
  const width = await trend.evaluate(el => [el.scrollWidth, el.clientWidth]);
  assert.ok(width[0] <= width[1] + 1);
});
