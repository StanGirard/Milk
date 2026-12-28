import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { installation, random } from "../composition/installation.mjs";

test("Comptoir uses a real isolated draft, live chart, concurrent edits and cumulative snapshot", async t => {
  const { origin, bootstrap } = await installation(t, { signup: true });
  const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
  t.after(() => browser.close());
  const open = width => browser.newPage({ baseURL: origin, viewport: { width, height: 900 }, locale: "fr-FR" });
  const owner = await open(1280);
  const partner = await open(390);
  const errors = [];
  for (const page of [owner, partner]) {
    page.setDefaultTimeout(7500);
    page.on("pageerror", e => errors.push(e.message));
  }
  async function call(page, path, data, method = data ? "POST" : "GET") {
    const response = await page.request.fetch(origin + "/api/" + path, { method, data, headers: { origin } });
    assert.equal(response.status(), 200, path);
    return response.json();
  }
  const join = (page, name, token) => call(page, "join", { token, name, email: name + "@example.org", password: random() });
  await join(owner, "camille", bootstrap);
  const invite = await call(owner, "invites", { email: "lou@example.org" });
  const { user } = await join(partner, "lou", invite.token);
  const buyer = owner.frameLocator("iframe");
  const seller = partner.frameLocator("iframe");
  const button = (app, name) => app.getByRole("button", { name, exact: true });
  const ready = app => expect(app.locator("#connection")).toHaveText("Données d’exemple");
  async function add(app, label, amount) {
    await button(app, "Nouvelle vente").click();
    await app.getByLabel("Libellé").fill(label);
    await app.getByLabel("Montant").fill(amount);
    await button(app, "Enregistrer").click();
    await expect(app.getByRole("dialog")).toBeHidden();
    await expect(app.locator("#rows")).toContainText(label);
    await expect(app.locator("#connection")).toHaveText("Données de l’équipe");
  }
  await owner.goto("/");
  await owner.getByRole("button", { name: /^Comptoir/ }).click();
  await owner.getByLabel("Adresse de l’application").fill("caisse");
  await owner.getByRole("button", { name: /^Brouillon/ }).click();
  await button(owner, "Créer le brouillon").click();
  await ready(buyer);
  await add(buyer, "Test isolé", "90.20");
  const draft = await call(owner, "apps/caisse");
  assert.equal(draft.version, 0);
  await owner.goto("/");
  await button(owner, "Brouillons").click();
  await expect(owner.locator(".card")).toHaveCount(1);
  await expect(owner.locator(".card .launch")).toHaveAttribute("href", "/apps/caisse/preview/" + draft.revisionId);
  await owner.getByRole("link", { name: "Studio de Comptoir" }).click();
  await owner.locator("article").getByRole("button", { name: "Publier", exact: true }).click();
  await button(owner.getByRole("dialog"), "Publier").click();
  await expect(owner.getByText("Version 1 en ligne.")).toBeVisible();
  await call(owner, "apps/caisse/members/" + user.id, { role: "viewer" }, "PUT");
  await Promise.all([owner.goto("/apps/caisse"), partner.goto("/apps/caisse")]);
  await Promise.all([ready(buyer), ready(seller)]);
  await add(buyer, "Commande atelier", "83.20");
  await expect(seller.locator('#metrics [data-metric="total"] strong')).toContainText("83,20");
  await expect(seller.locator(".record")).toHaveCount(1);
  await seller.locator(".record").click();
  await buyer.locator(".record").click();
  await buyer.getByLabel("Montant").fill("45.99");
  await buyer.getByLabel("Montant").press("Enter");
  await expect(seller.locator(".record")).toContainText("45,99");
  await seller.getByLabel("Montant").fill("1");
  await button(seller, "Enregistrer").click();
  await expect(seller.locator("#issue")).toContainText("Cette vente a changé");
  await button(seller, "Annuler").click();
  await button(seller, "Relevés").click();
  await expect(seller.locator("#rows")).toContainText("Aucun relevé");
  const result = await call(owner, "apps/caisse/jobs/releve/run", { version: 1 });
  assert.equal(result.rows, 1);
  await expect(seller.locator("#rows")).toContainText("45,99");
  await buyer.locator(".record").click();
  await button(buyer, "Supprimer").click();
  await button(buyer, "Confirmer la suppression").click();
  await expect(buyer.locator("#rows")).toContainText("Créez une vente");
  await expect(seller.locator("#rows")).toContainText("45,99");
  await button(seller, "Journal").click();
  await expect(seller.locator("#rows")).toContainText("Créez une vente");
  assert.deepEqual(errors, []);
});
