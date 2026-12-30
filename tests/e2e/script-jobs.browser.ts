import assert from "node:assert/strict";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { random } from "../tenant-runtime/fixture.js";
import { setupStudio } from "./studio-fixture.js";

test("Studio builds a JavaScript report, tries synthetic data and checks a draft without publishing it", async t => {
  const { page, modal, shot, button, deploy, mobile, desktop, save, review, requests } = await setupStudio(t);
  const slug = "atelier";
  await deploy(slug, { commandes: { visibility: "team", columns: { montant: "number", payee: "boolean" } },
    privee: { visibility: "personal", columns: { solde: "number" } } });
  await page.goto("/studio/atelier#taches");
  await button("Script JavaScript").click();
  await modal.getByLabel("Nom de la tâche").fill("total_paye");
  await modal.getByLabel("Source du script").selectOption("rows");
  await expect(modal.getByLabel("Table à lire")).toHaveValue("commandes");
  await expect(modal.getByLabel("Table à lire").locator("option")).toHaveCount(1);
  await modal.getByLabel("Lignes les plus récentes").fill("50");
  await modal.getByLabel("Fréquence").selectOption("0 * * * *");
  await shot("script-source");
  await button("Continuer").click();
  const code = modal.getByLabel("Code JavaScript");
  await code.fill("return {");
  await button("Tester le calcul").click();
  await expect(modal).toContainText("ligne 1");
  await code.fill("const sum = 42;\nreturn { total: absent };");
  await button("Tester le calcul").click();
  await expect(modal).toContainText("ligne 2");
  await expect(modal).toContainText("noms des variables");
  await code.fill("return { x: 'é'.repeat(32765) }");
  await button("Tester le calcul").click();
  await expect(modal).toContainText(/JOB_SIZE.*65\s?538 octets.*65\s?536 octets/);
  const script = "const ventes = rows.filter(row => row.payee);\n" +
    "const total = ventes.reduce((n, row) => n + row.montant, 0);\nreturn { total, jour: today };";
  await code.fill(script);
  await button("Tester le calcul").click();
  await expect(modal).toContainText("Calcul réussi");
  await expect(modal.getByRole("status")).toContainText("40");
  await shot("script-example");
  await page.setViewportSize(mobile);
  await code.fill(script + "\n");
  await code.fill(script);
  await button("Tester le calcul").click();
  await expect(modal.getByText("Calcul réussi")).toBeInViewport();
  await shot("script-example-mobile");
  await button("Continuer").click();
  await expect(modal.getByLabel("Colonne", { exact: true }).first()).toHaveValue("total");
  await expect(modal.locator('[name="type"]').last()).toHaveValue("text");
  await modal.getByLabel("Nom de la table").fill("ventes");
  await shot("script-destination-mobile");
  const id = await save();
  const report = await review(id);
  assert.deepEqual(report.jobs[0].after?.action, {
    type: "script", code: script, table: "ventes",
    source: { type: "rows", table: "commandes", columns: ["montant", "payee"], limit: 50 },
  });
  assert.equal(report.jobs[0].after?.cron, "0 * * * *");
  assert.deepEqual(report.schema?.tables.ventes.columns, { total: "number", jour: "text" });
  await expect(page.locator(".review-tests")).toContainText("Non testée");
  await page.getByRole("link", { name: "Ouvrir les tâches pour les tester" }).click();
  await button("Tester la tâche").click();
  await expect(modal).toContainText("Données d’aperçu");
  await expect(modal).toContainText("50 lignes maximum");
  await shot("script-test-mobile");
  await button("Lancer le test").click();
  await expect(page.locator(".job-check")).toContainText("Test réussi");
  await expect(page.locator(".job-sample")).toContainText("0");
  assert.ok(requests.every(url => !url.includes("/promote") && !url.endsWith("/run")));
  await shot("script-passed-mobile");
  await page.setViewportSize(desktop);
  await shot("script-passed");
  await button("Modifier la tâche").click();
  await expect(modal.getByLabel("Lignes les plus récentes")).toHaveValue("50");
  await button("Continuer").click();
  await expect(code).toHaveValue(script);
  await button("Continuer").click();
  await expect(modal.getByLabel("Table de destination")).toHaveValue("ventes");
  await page.keyboard.press("Escape");
  await page.goto("/studio/atelier?revision=" + id);
  await button("Publier").click();
  await expect(modal.locator(".review-tests")).toContainText("Test réussi");
  await modal.getByRole("button", { name: "Publier", exact: true }).click();
  await expect(page.getByText("Version 2 en ligne.")).toBeVisible();
  await button("Tâches").click();
  await expect(page.locator(".job-check")).toContainText("Test à refaire");
  await button("Exécuter maintenant").click();
  await modal.getByRole("button", { name: "Exécuter maintenant", exact: true }).click();
  await expect(page.locator(".job-history")).toContainText("1 ligne");
  await button("Avancé").click();
  await button("Journal").click();
  await page.getByLabel("Filtrer le journal").selectOption("releases");
  await expect(page.getByText("Version 2 · Session web")).toBeVisible();
  await expect(page.getByText("Test d’une tâche")).toHaveCount(0);
  await page.getByLabel("Filtrer le journal").selectOption("jobs");
  await expect(page.getByText("Test d’une tâche")).toBeVisible();
});

test("a real POST requires individual owner confirmation and an invalid result stays advisory on publish", async t => {
  let calls = 0;
  const key = random();
  const { page, modal, shot, button, deploy, save, post, mobile, desktop } = await setupStudio(t, {
    async externalApi(def, op, credential, input) {
      calls++;
      assert.ok(credential === key);
      assert.equal(def.accept, "json-sse");
      assert.equal(op.name, "stats");
      assert.equal(input.path, "/rpc");
      return { data: { total: "fake-private-note" } };
    },
  });
  await deploy("atelier");
  await page.goto("/studio/atelier#taches");
  await button("Synchroniser une API").click();
  await button("Connecter une API").click();
  const api = page.getByRole("dialog", { name: "API sur mesure" });
  await api.getByLabel("Nom de la connexion").fill("Stats");
  await api.getByLabel("Adresse de l’API").fill("https://metrics.example");
  await api.getByLabel("Méthodes autorisées").selectOption("POST");
  await api.getByLabel("Format de réponse").selectOption("json-sse");
  await expect(api).toContainText("Accept: application/json, text/event-stream");
  await shot("script-connection");
  await api.locator('input[type="password"]').fill(key);
  await api.getByRole("button", { name: "Enregistrer la connexion" }).click();
  await expect(api).not.toBeVisible();
  await modal.getByLabel("Chemin de l’API").fill("/rpc");
  await modal.getByLabel("Corps de la requête").fill('{"query":"{ total }"}');
  await button("Continuer").click();
  await modal.getByLabel("Chemin JSON").fill("data.total");
  await modal.getByLabel("Colonne").fill("total");
  await button("Continuer").click();
  const id = await save();
  await button("Tâches").click();
  await button("Tester la tâche").click();
  await expect(modal).toContainText("POST https://metrics.example/rpc");
  await expect(modal).toContainText("query");
  const launch = button("Lancer le test");
  await expect(launch).toBeDisabled();
  await shot("script-post");
  await page.setViewportSize(mobile);
  await shot("script-post-mobile");
  await button("Annuler").click();
  assert.equal(calls, 0);
  await button("Tester la tâche").click();
  await modal.getByRole("checkbox").check();
  await launch.click();
  await expect(page.locator(".job-check")).toContainText("Échec du test");
  await expect(page.locator(".job-check")).toContainText("data.total → total");
  await expect(page.locator(".job-check")).toContainText("JOB_FIELDS");
  await page.locator(".job-check").getByText("Structure reçue").click();
  await expect(page.locator(".job-check .job-excerpt dl")).toContainText("objet · 1 champ");
  await expect(page.locator(".job-check .job-excerpt dl")).toContainText("texte");
  await expect(page.locator(".job-check")).not.toContainText("fake-private-note");
  assert.equal(calls, 1);
  await shot("script-failed-mobile");
  await page.setViewportSize(desktop);
  await page.goto("/studio/atelier?revision=" + id);
  await button("Publier").click();
  await expect(modal.locator(".review-tests")).toContainText("Échec du test");
  await expect(modal.locator(".review-verdict.warning")).toContainText("Publication possible · 1 tâche à vérifier");
  await expect(modal.getByLabel("Autoriser aussi les requêtes POST", { exact: false })).not.toBeChecked();
  await expect(modal).toContainText("ne bloquent pas la publication");
  await expect(modal.getByRole("button", { name: "Publier", exact: true })).toBeEnabled();
  await shot("script-review-failed");
  await page.setViewportSize(mobile);
  await shot("script-review-failed-mobile");
  await button("Annuler").click();
  await post("revisions/" + id + "/promote", { version: 1 });
  assert.equal(calls, 1);
  await page.goto("/studio/atelier#taches");
  await button("Activer").click();
  await expect(modal).toContainText("Autoriser les envois planifiés");
  await expect(modal).toContainText("requête POST");
  await button("Annuler").click();
  await expect(button("Activer")).toBeVisible();
  assert.equal(calls, 1);
  await button("Exécuter maintenant").click();
  await modal.getByRole("button", { name: "Exécuter maintenant", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("JOB_FIELDS");
  await expect(page.getByRole("status")).toHaveAttribute("data-failed", "true");
  const history = page.locator(".job-history");
  await expect(history).toContainText("data.total → total");
  await expect(history).toContainText("Type attendu « nombre » · Reçu « texte »");
  await history.getByText("Structure reçue").click();
  await expect(history.locator(".job-excerpt dl")).toContainText("texte");
  await expect(history).not.toContainText("fake-private-note");
  assert.equal(calls, 2);
  await shot("script-history-failed-mobile");
});

test("convert an hourly sync into a script and check GET and local tasks together without posting", async t => {
  const calls: string[] = [];
  const { page, modal, shot, button, deploy, post, mobile, desktop, save, review, requests } = await setupStudio(t, {
    async externalApi(_def, op, _credential, input) {
      calls.push(op.method);
      assert.equal(input.path, "/invoices");
      return { result: { total: "32.5" } };
    },
  });
  const { revisionId } = await deploy("atelier", { stats: { visibility: "report", columns: { total: "number" } } });
  await post("integrations", { app: "atelier", key: random(), label: "Invoices",
    definition: { kind: "http", origin: "https://metrics.example", auth: "bearer",
      actions: [
        { name: "invoices", title: "Invoices", method: "GET", path: "/", dynamic: true, fields: [], execution: "scheduled" },
        { name: "report", title: "Report", method: "POST", path: "/report", fields: [], execution: "scheduled" },
      ] } });
  let id = revisionId;
  async function add(name: string, action: object, api?: string) {
    const definition = { cron: "0 * * * *", timezone: "Europe/Paris", action };
    id = (await post("apps/atelier/drafts", { version: 1, revisionId: id, api, job: { name, definition } })).revisionId;
  }
  await add("sync_invoices", { type: "api_snapshot", table: "stats", fields: { total: "result.total" },
    api: "invoices", method: "GET", input: { path: "/invoices", query: { since: "{{month_start}}" } } }, "invoices");
  await add("daily", { type: "script", code: "return { total: 6 * 7 };", table: "stats" });
  await add("send_report", { type: "script", table: "stats", code: "return { total: data.count };",
    source: { type: "api", api: "report", method: "POST" } }, "report");
  await page.goto("/studio/atelier?revision=" + id + "#taches");
  for (const job of ["sync_invoices", "daily", "send_report"]) {
    const card = page.locator(".job-card").filter({ hasText: job });
    await card.getByText("Lire le dernier relevé", { exact: true }).click();
    await expect(card.locator(".copy code:visible")).toHaveText(
      `await milk.from("stats").select().eq("user_id", "job/${job}").order("created_at", { ascending: false }).range(0, 0)`);
  }
  await button("Transformer avec JavaScript").click();
  await expect(modal.getByLabel("Nom de la tâche")).toHaveValue("sync_invoices");
  await expect(modal.getByLabel("Chemin de l’API")).toHaveValue("/invoices");
  await expect(modal.getByLabel("Paramètres d’URL")).toHaveValue(/month_start/);
  await expect(modal.getByLabel("Fréquence")).toHaveValue("0 * * * *");
  await button("Continuer").click();
  const code = modal.getByLabel("Code JavaScript");
  await expect(code).toHaveValue(/total: data\?\.result\?\.total/);
  await button("Tester le calcul").click();
  await expect(modal.getByRole("status")).toContainText("10");
  await code.fill("return { total: Number(data.result.total) };");
  await button("Continuer").click();
  await expect(modal.getByLabel("Table de destination")).toHaveValue("stats");
  id = await save();
  const saved = (await review(id)).jobs.find(job => job.name === "sync_invoices");
  assert.equal(saved?.after?.action.type, "script");
  await button("Tâches").click();
  await page.setViewportSize(mobile);
  await button("Tester les lectures (2)").click();
  await expect(modal).toContainText("sync_invoices");
  await expect(modal).toContainText("daily");
  await expect(modal).not.toContainText("send_report");
  await expect(modal.getByRole("checkbox")).toHaveCount(0);
  assert.deepEqual(calls, []);
  await shot("script-group-mobile");
  await button("Lancer les 2 tests").click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".job-counts")).toContainText("2 réussis");
  await expect(page.locator(".job-counts")).toContainText("1 à tester");
  await expect(page.locator(".job-sample").filter({ hasText: "32,5" })).toHaveCount(1);
  await expect(page.locator(".job-sample").filter({ hasText: "42" })).toHaveCount(1);
  await expect(page.locator(".job-card").filter({ hasText: "send_report" })).toContainText("Non testée");
  assert.deepEqual(calls, ["GET"]);
  assert.ok(requests.every(url => !url.includes("/promote") && !url.endsWith("/run")));
  await page.setViewportSize(desktop);
  await shot("script-group");
});
