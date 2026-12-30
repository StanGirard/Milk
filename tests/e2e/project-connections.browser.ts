import assert from "node:assert/strict";
import { test } from "node:test";
import { expect, type Page } from "@playwright/test";
import { ApiCatalogSchema, type HttpIntegration } from "../../packages/core/src/index.js";
import { random } from "../tenant-runtime/fixture.js";
import { setupStudio } from "./studio-fixture.js";

const read = (name: string, title: string) => ({ name, title, method: "GET" as const, path: "/" + name, fields: [] });
function connection(label: string, actions: HttpIntegration["actions"]) {
  return { label, key: random(), definition: { kind: "http", origin: "https://mesures.example", auth: "bearer", actions } };
}

async function management(page: Page) {
  const response = await page.request.get("/api/integrations");
  const { management } = ApiCatalogSchema.parse(await response.json());
  assert.ok(management);
  return management;
}

test("reuse the selected private or organization action on the working revision without granting access or making a call", async t => {
  let calls = 0;
  const { page, modal, shot, button, deploy, save, review, post, origin } = await setupStudio(t, {
    async externalApi() { calls++; return {}; },
  });
  const live = await deploy("atelier");
  const team = connection("Facturation", [
    read("solde", "Consulter le solde"), read("ventes", "Lire les ventes"),
    { ...read("factures", "Créer une facture"), method: "POST" },
    { ...read("bilan", "Relevé de la semaine"), execution: "scheduled" },
  ]);
  const own = connection("Caisse", [read("solde_local", "Consulter le solde"), read("mouvements", "Lister les mouvements")]);
  await post("integrations", team);
  await post("integrations", { ...own, app: "atelier" });
  await post("integrations", connection("Livraison", [read("colis", "Suivre un colis")]));
  const { apps: [app], integrations: [service, paused] } = await management(page);
  const grant = await page.request.put("/api/integrations/" + service.id + "/apps/atelier", {
    headers: { origin }, data: { appId: app.id, revision: service.revision, allow: ["solde"] },
  });
  assert.equal(grant.status(), 200);
  const pause = await page.request.put("/api/integrations/" + paused.id, {
    headers: { origin }, data: { revision: paused.revision, enabled: false },
  });
  assert.equal(pause.status(), 200);
  const other = await post("apps/atelier/drafts", { version: 1, revisionId: live.revisionId, api: "ventes" });
  await page.goto("/studio/atelier#api");
  const directory = page.getByRole("region", { name: "Actions disponibles" });
  const row = (id: string) => directory.getByRole("article", { name: new RegExp(" · " + id + "$") });
  const add = (id: string) => row(id).getByRole("button", { name: "Ajouter au brouillon" });
  await expect(row("solde")).toContainText("Déjà autorisée");
  await expect(row("ventes")).toContainText("À faire autoriser");
  // A sibling draft also requests this action. The live revision still offers to add it.
  await expect(add("ventes")).toBeVisible();
  await expect(row("ventes").getByRole("link")).toHaveCount(0);
  await expect(row("colis")).toContainText("En pause");
  await expect(add("colis")).toHaveCount(0);
  await expect(row("bilan")).toContainText("Tâches uniquement");
  await expect(row("bilan")).not.toContainText("milk.api.call");
  await expect(page.locator("input[type=password]")).toHaveCount(0);
  await shot("reuse-actions");
  await page.setViewportSize({ width: 320, height: 740 });
  await directory.getByRole("button", { name: "Organisation" }).click();
  await expect(row("solde_local")).toHaveCount(0);
  const search = directory.getByLabel("Rechercher une action");
  await search.fill("  releve  ");
  await expect(directory.getByRole("article")).toHaveCount(1);
  await expect(row("bilan")).toBeVisible();
  await directory.getByRole("button", { name: "Cette app" }).click();
  await button("Effacer les filtres").click();
  await directory.getByRole("button", { name: "Cette app" }).click();
  await expect(row("solde")).toHaveCount(0);
  await shot("reuse-private-mobile");
  await add("solde_local").click();
  await expect(modal).toContainText("Caisse · Cette app · solde_local");
  await expect(modal.getByLabel("Partir de")).toHaveValue(live.revisionId);
  await expect(modal.locator("input[type=password]")).toHaveCount(0);
  const first = await save();
  assert.deepEqual((await review(first)).actions.map(a => [a.name, a.status]), [["solde_local", "ready"]]);
  await page.goto("/studio/atelier?revision=" + first + "#api");
  await expect(row("solde_local")).toContainText("À publier");
  await directory.getByRole("link", { name: "E-mails et stockage" }).click();
  await expect(page).toHaveURL(origin + "/studio/atelier?revision=" + first + "#services");
  await page.getByRole("link", { name: "Actions et connexions" }).click();
  await expect(page).toHaveURL(origin + "/studio/atelier?revision=" + first + "#api");
  await expect(page.getByLabel("Révision de travail")).toHaveValue(first);
  await add("ventes").click();
  await expect(modal).toContainText("Facturation · Organisation · ventes");
  await expect(modal).toContainText("devra autoriser cette action");
  await expect(modal.getByLabel("Partir de")).toHaveValue(first);
  await shot("reuse-add-mobile");
  const second = await save();
  assert.deepEqual((await review(second)).actions.map(a => [a.name, a.status]), [["solde_local", "ready"], ["ventes", "denied"]]);
  assert.deepEqual((await review(other.revisionId)).actions.map(a => a.name), ["ventes"]);
  assert.deepEqual((await management(page)).integrations[0].grants[0].allow, ["solde"]);
  await page.goto("/studio/atelier?revision=" + second + "#api");
  await add("factures").click();
  await expect(modal).toContainText("Créer le brouillon ne déclenche aucun envoi");
  const third = await save();
  await page.goto("/studio/atelier?revision=" + third + "#api");
  const report = await review(third);
  assert.deepEqual(report.actions.filter(a => a.status === "denied").map(a => a.name), ["ventes", "factures"]);
  const approve = row("ventes").getByRole("link", { name: "Examiner la demande" });
  await expect(approve).toHaveAttribute("href", report.actions.find(a => a.name === "ventes")!.approvalUrl!);
  await expect(add("ventes")).toHaveCount(0);
  await approve.click();
  await expect(modal.getByRole("checkbox")).toHaveCount(1);
  await expect(modal).toContainText("Accès conservés · solde");
  await expect(button("Enregistrer les accès")).toBeDisabled();
  await modal.getByLabel(/Lire les ventes/).check();
  await shot("reuse-grant-mobile");
  const [request] = await Promise.all([
    page.waitForRequest(r => r.method() === "PUT" && r.url().endsWith("/apps/atelier")),
    button("Enregistrer les accès").click(),
  ]);
  assert.deepEqual(request.postDataJSON().request, { revisionId: third, name: "ventes" });
  await expect(modal).toHaveCount(0);
  await page.getByRole("link", { name: "Revenir à la révision" }).click();
  await expect(page.getByLabel("Révision de travail")).toHaveValue(third);
  assert.deepEqual((await management(page)).integrations[0].grants[0].allow, ["solde", "ventes"]);
  assert.deepEqual((await review(third)).actions.filter(a => a.status === "denied").map(a => a.name), ["factures"]);
  assert.ok((await review(second)).canPublish);
  const browser = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.body.innerText]));
  assert.ok([team, own].every(({ key }) => !browser.includes(key)));
  assert.equal(calls, 0);
});

test("the first draft never looks live and a changed action needs a fresh draft", async t => {
  const { page, post, origin, review, save, button, shot, modal } = await setupStudio(t);
  const team = connection("Facturation", [read("solde", "Consulter le solde")]);
  await post("integrations", team);
  const manifest = { app: "atelier", frontend: "web", services: { api: ["solde", "absente"] } };
  const html = Buffer.from("<!doctype html><title>Atelier</title><h1>Atelier</h1>").toString("base64");
  const draft = await post("deploy", {
    manifest, mode: "draft", assets: { "index.html": html },
    source: { "milk.yaml": Buffer.from(JSON.stringify(manifest)).toString("base64"), "web/index.html": html },
  });
  const { apps: [app], integrations: [service] } = await management(page);
  const grant = await page.request.put("/api/integrations/" + service.id + "/apps/atelier", {
    headers: { origin }, data: { appId: app.id, revision: service.revision, allow: ["solde"] },
  });
  assert.equal(grant.status(), 200);
  await page.goto("/studio/atelier#api");
  const row = page.getByRole("article", { name: "Consulter le solde · solde" });
  await expect(row).toContainText("À publier");
  await expect(row).not.toContainText("En service");
  await expect(page.getByText("absente · Connexion introuvable", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "Revenir au brouillon" })).toHaveAttribute("href", "/studio/atelier?revision=" + draft.revisionId);
  const { integrations: [current] } = await management(page);
  const changed = await page.request.put("/api/integrations/" + service.id, {
    headers: { origin }, data: { revision: current.revision, definition: { ...team.definition, actions: [
      { ...team.definition.actions[0], path: "/v2/solde" },
    ] } },
  });
  assert.equal(changed.status(), 200);
  await page.reload();
  await expect(row).toContainText("Action modifiée");
  await expect(row.getByRole("link", { name: "Examiner la demande" })).toHaveCount(0);
  await shot("reuse-changed");
  await button("Créer un nouveau brouillon").click();
  await expect(modal.getByLabel("Partir de")).toHaveValue(draft.revisionId);
  const next = await save();
  assert.equal((await review(draft.revisionId)).actions[0].status, "changed");
  assert.equal((await review(next)).actions[0].status, "denied");
});

test("revoking a published action affects only the selected app and an editor can pass on its exact approval link", async t => {
  const { page, browser, modal, shot, button, deploy, review, post, origin } = await setupStudio(t);
  const base = await deploy("atelier");
  await deploy("catalogue");
  const { apps } = await management(page);
  const team = connection("Ventes", [read("recettes", "Lire les recettes"), read("frais", "Lire les frais")]);
  await post("integrations", { ...team, projects: apps.map(({ id, ownerId }) => ({ id, ownerId })) });
  const draft = await post("apps/atelier/drafts", { version: 1, revisionId: base.revisionId, api: "recettes" });
  await post("revisions/" + draft.revisionId + "/promote", { version: 1 });
  await page.goto("/connections#api");
  await button("Gérer les accès · 2").click();
  await modal.getByLabel("Application").selectOption(apps[0].id);
  await modal.getByLabel(/Lire les recettes/).uncheck();
  await expect(modal.getByRole("status")).toContainText("Retrait immédiat pour /atelier");
  await expect(modal.getByRole("status")).toContainText("recettes");
  await expect(modal.getByRole("status")).not.toContainText("frais");
  await shot("reuse-revoke");
  await button("Enregistrer les accès").click();
  await expect(modal).toHaveCount(0);
  const { integrations: [{ grants }] } = await management(page);
  assert.deepEqual(grants.find(g => g.appId === apps[0].id)?.allow, ["frais"]);
  assert.deepEqual(grants.find(g => g.appId === apps[1].id)?.allow, ["frais", "recettes"]);
  const report = await review(draft.revisionId);
  const approval = report.actions[0].approvalUrl;
  assert.ok(approval);
  await page.goto("/studio/atelier#api");
  const link = page.getByRole("link", { name: "Examiner la demande" });
  await expect(link).toHaveAttribute("href", approval);
  await link.click();
  await button("Fermer").click();
  await expect(page.getByRole("link", { name: "Revenir à la révision" })).toHaveAttribute("href", "/studio/atelier?revision=" + draft.revisionId);
  const editor = await browser.newPage({ baseURL: origin, viewport: { width: 390, height: 844 } });
  const email = "lise@example.org";
  const { token } = await post("invites", { email });
  const joined = await editor.request.post("/api/join", {
    data: { name: "Lise", email, token, password: random() }, headers: { origin },
  });
  assert.equal(joined.status(), 200);
  const { user } = await joined.json();
  const invited = await page.request.put("/api/apps/atelier/members/" + user.id, { headers: { origin }, data: { role: "editor" } });
  assert.equal(invited.status(), 200);
  await editor.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const lists: string[] = [];
  editor.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/senders" || path === "/api/buckets") lists.push(path);
  });
  await editor.goto("/studio/atelier#api");
  await editor.getByRole("button", { name: "Copier le lien d’autorisation" }).click();
  await expect.poll(() => editor.evaluate(() => navigator.clipboard.readText())).toBe(approval);
  await expect(editor.getByRole("link", { name: "Examiner la demande" })).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Ajouter une connexion" })).toHaveCount(0);
  await expect(editor.locator("input[type=password]")).toHaveCount(0);
  assert.ok(!(await editor.content()).includes(team.key));
  await editor.getByRole("link", { name: "E-mails et stockage" }).click();
  await expect(editor.getByText("Le propriétaire gère cette connexion.")).toHaveCount(2);
  assert.deepEqual(lists, []);
});

test("bulk selection of filtered API recipients keeps the hidden choices and grants only the visible additions", async t => {
  const { page, modal, button, deploy, post, mobile } = await setupStudio(t);
  for (const slug of ["commandes", "livraisons", "ventes-paris", "ventes-lyon", "presences", "materiel", "planning", "veille"]) {
    await deploy(slug);
  }
  await post("secrets", { name: "RIVAGE_API_KEY", value: random() });
  await page.setViewportSize(mobile);
  await page.goto("/variables");
  await page.getByRole("article", { name: "RIVAGE_API_KEY" }).getByRole("button", { name: "Utiliser" }).click();
  await modal.getByRole("button", { name: /^API sur mesure/ }).click();
  await modal.getByLabel("Adresse de l’API").fill("https://rivage.example");
  await modal.getByLabel("Méthodes autorisées").selectOption("GET");
  const search = modal.getByLabel("Filtrer les projets");
  const scope = modal.getByRole("group", { name: "Projets autorisés" });
  await scope.getByRole("checkbox", { name: /planning/ }).check();
  await search.fill("ventes");
  await expect(scope.getByRole("checkbox")).toHaveCount(2);
  await button("Sélectionner les 2 résultats").click();
  await expect(scope).toContainText("3 projets sur 8 · dont 1 hors filtre");
  await button("Désélectionner les 2 résultats").click();
  await expect(scope).toContainText("1 projet sur 8 · dont 1 hors filtre");
  await search.fill("inconnu");
  await expect(scope.getByRole("button")).toHaveCount(0);
  await search.fill("paris");
  await button("Sélectionner ce résultat").click();
  await search.fill("ventes");
  await button("Sélectionner les 2 résultats").click();
  await search.fill("");
  await expect(scope.getByRole("checkbox", { checked: true })).toHaveCount(3);
  await button("Créer la connexion").click();
  await expect(modal).toHaveCount(0);
  const { apps, integrations: [{ grants }] } = await management(page);
  assert.deepEqual(apps.filter(a => grants.some(g => g.appId === a.id)).map(a => a.slug), ["planning", "ventes-lyon", "ventes-paris"]);
});

test("an owner can reuse only this app’s approved sender and bucket with no new credentials", async t => {
  const keys = [random(), random(), random()];
  let object = Buffer.alloc(0);
  let checks = 0;
  const { page, post, deploy, modal, button, shot } = await setupStudio(t, {
    resend: {
      async domains() { checks++; return { restricted: true, domains: [] }; },
      async send() { throw new Error("Unexpected send"); },
    },
    async objects(_settings, _pair, _prefix, _id, method, content) {
      checks++;
      if (method === "PUT") object = Buffer.from(content!);
      if (method === "GET") return object;
      if (method === "DELETE") object = Buffer.alloc(0);
      return Buffer.alloc(0);
    },
  });
  await deploy("atelier");
  await deploy("archives");
  for (const { id, ownerId, slug } of (await management(page)).apps) {
    const allowed = [{ id, ownerId }];
    await post("senders", { key: "re_" + keys[0], from: slug + "@example.org", recipients: "members", allowed });
    await post("buckets", { provider: "s3", endpoint: "https://objects.example", bucket: slug, region: "auto",
      accessKeyId: keys[1], secretAccessKey: keys[2], allowed });
  }
  const initial = checks;
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/studio/atelier#services");
  await expect(page.getByText("1 expéditeur de l’organisation", { exact: false })).toBeVisible();
  await expect(page.getByText("1 bucket S3 de l’organisation", { exact: false })).toBeVisible();
  await shot("reuse-services-mobile");
  await button("Choisir un expéditeur").click();
  await expect(modal).toContainText("atelier@example.org");
  await expect(modal).not.toContainText("archives@example.org");
  await expect(modal.locator("input[type=password]")).toHaveCount(0);
  await button("Utiliser cet expéditeur").click();
  await expect(button("Modifier Resend")).toBeVisible();
  await button("Choisir un bucket partagé").click();
  await expect(modal.getByLabel("Stockage S3")).toContainText("atelier");
  await expect(modal.getByLabel("Stockage S3")).not.toContainText("archives");
  await expect(modal.locator("input[type=password]")).toHaveCount(0);
  await button("Utiliser ce bucket").click();
  await expect(button("Modifier le stockage")).toBeVisible();
  await expect(page.getByText("À ajouter au brouillon", { exact: true })).toHaveCount(2);
  assert.equal(checks, initial);
  const state = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.body.innerText]));
  assert.ok(keys.every(key => !state.includes(key)));
});
