import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { random } from "../tenant-runtime/fixture.js";
import { setupStudio } from "./studio-fixture.js";

test("from a private dashboard without a database to an hourly sync, with a dry run, activation and live history", async t => {
  let calls = 0;
  let offline = false;
  const key = random();
  const { page, browser, origin, modal, shot, button, deploy, mobile, desktop, save, review, post } = await setupStudio(t, {
    async externalApi(def, op, credential, input) {
      calls++;
      assert.ok(credential === key);
      assert.equal(def.origin, "https://metrics.example");
      assert.equal(op.name, "stats");
      assert.equal(input.path, "/v1/stats");
      if (offline) throw Error("offline");
      return { data: { unique: 216, views: 984 } };
    },
  });
  const slug = "dashboard-demo";
  await deploy(slug);
  await page.goto("/studio/" + slug + "#taches");
  await expect(button("Synchroniser une API")).toBeVisible();
  await shot("jobs-empty");
  await button("Synchroniser une API").click();
  await expect(button("Connecter une API")).toBeVisible();
  await shot("jobs-connect");
  await button("Connecter une API").click();
  const form = page.getByRole("dialog", { name: "API sur mesure" });
  await form.getByLabel("Nom de la connexion").fill("Stats");
  await form.getByLabel("Adresse de l’API").fill("https://metrics.example");
  await expect(form.getByLabel("Utilisation autorisée")).toHaveValue("scheduled");
  await form.locator('input[type="password"]').fill(key);
  await form.getByRole("button", { name: "Enregistrer la connexion" }).click();
  await expect(form).not.toBeVisible();
  await expect(modal.getByLabel("API autorisée pour les tâches")).toHaveValue("stats");
  await modal.getByLabel("Chemin de l’API").fill("/v1/stats");
  await modal.getByLabel("Paramètres d’URL").fill('{ "from": "{{hour_ago}}" }');
  await shot("jobs-source");
  await page.setViewportSize(mobile);
  await shot("jobs-source-mobile");
  await button("Continuer").click();
  await expect(modal.getByLabel("Nom de la table")).toHaveValue("releves_stats");
  await modal.getByLabel("Chemin JSON").fill("data.unique");
  await modal.getByLabel("Colonne").fill("visiteurs");
  await button("Ajouter une valeur").click();
  await modal.getByLabel("Chemin JSON").last().fill("data.views");
  await modal.getByLabel("Colonne").last().fill("vues");
  await shot("jobs-mapping-mobile");
  await page.setViewportSize(desktop);
  await modal.getByText("Vérifier sur une réponse fictive").click();
  await modal.getByLabel("Exemple JSON").fill('{"data":{"unique":1}}');
  await button("Continuer").click();
  await expect(modal).toContainText("Vérifiez chaque chemin");
  await modal.getByLabel("Exemple JSON").fill('{"data":{"unique":123,"views":456}}');
  await shot("jobs-mapping");
  await button("Continuer").click();
  await expect(modal.getByLabel("Fréquence")).toHaveValue("0 * * * *");
  await expect(modal.getByLabel("Fuseau horaire")).toHaveValue("Europe/Paris");
  await expect(modal.getByLabel("Nom de la tâche")).toHaveValue("sync_stats");
  await button("Vérifier l’horaire").click();
  await expect(modal).toContainText("Prochaine échéance théorique");
  await expect(modal).toContainText("123");
  await shot("jobs-clock");
  await page.setViewportSize(mobile);
  await shot("jobs-clock-mobile");
  const id = await save(slug);
  const draft = await review(id, slug);
  assert.equal(draft.schema?.tables.releves_stats.visibility, "report");
  assert.deepEqual(draft.jobs[0].after?.action, {
    type: "api_snapshot", api: "stats", method: "GET", input: { path: "/v1/stats", query: { from: "{{hour_ago}}" } },
    fields: { visiteurs: "data.unique", vues: "data.views" }, table: "releves_stats",
  });
  assert.equal(draft.jobs[0].after?.cron, "0 * * * *");
  assert.ok(!JSON.stringify(draft).includes(key));
  assert.equal(calls, 0);
  await post("revisions/" + id + "/promote", { version: 1 });
  // Wire the guide's client into the new report, as an author would after
  // checking out the app. Keep the dashboard open while the owner runs it.
  const guide = await readFile("docs/dashboard.md", "utf8");
  const script = /```js\n([\s\S]+?)\n```/.exec(guide)?.[1];
  assert.ok(script);
  const html = Buffer.from(`<!doctype html><html lang="fr"><head><script src="/sdk.js"></script></head>
    <body><p id="releve" aria-live="polite"></p><script>${script}</script></body></html>`).toString("base64");
  const checked = await page.request.get("/api/apps/" + slug + "/checkout");
  assert.equal(checked.status(), 200);
  const { manifest, source, version } = await checked.json();
  await post("deploy", { manifest, version, mode: "publish", source: { ...source, "web/index.html": html },
    assets: { "index.html": html } });
  const viewer = await browser.newPage({ baseURL: origin, storageState: await page.context().storageState() });
  await viewer.goto("/apps/" + slug);
  const latest = viewer.frameLocator("iframe").locator("#releve");
  await expect(latest).toHaveText("En attente du premier relevé");
  await page.goto("/studio/" + slug + "#taches");
  await button("Activer").click();
  await expect(button("Suspendre")).toBeVisible();
  assert.equal(calls, 0);
  await button("Exécuter maintenant").click();
  await modal.getByRole("button", { name: "Exécuter maintenant" }).click();
  await expect(page.getByRole("status")).toContainText("1 ligne");
  assert.equal(calls, 1);
  await expect(latest).toContainText("216 visiteurs · 984 vues");
  await expect(latest).toContainText("À jour");
  await shot("jobs-history-mobile");
  await page.setViewportSize(desktop);
  await shot("jobs-history");
  offline = true;
  await button("Exécuter maintenant").click();
  await modal.getByRole("button", { name: "Exécuter maintenant" }).click();
  await expect(page.getByRole("status")).toContainText("Dernier relevé conservé");
  await viewer.reload();
  await expect(latest).toContainText("216 visiteurs · 984 vues");
  await viewer.close();
  await button("Suspendre").click();
  await expect(button("Activer")).toBeVisible();
  await button("Modifier la tâche").click();
  await expect(modal.getByLabel("Chemin de l’API")).toHaveValue("/v1/stats");
  await button("Continuer").click();
  await expect(modal.getByLabel("Table de destination")).toHaveValue("releves_stats");
  await button("Continuer").click();
  await modal.getByLabel("Fréquence").selectOption("*/15 * * * *");
  const edited = await review(await save(slug), slug);
  assert.equal(edited.jobs[0].after?.cron, "*/15 * * * *");
  assert.deepEqual(edited.jobs[0].after?.action, draft.jobs[0].after?.action);
  // The new preview must load the actual SDK and read its own empty table.
  await expect(page.frameLocator("iframe").locator("#releve")).toHaveText("En attente du premier relevé");
  assert.equal(calls, 2);
});
