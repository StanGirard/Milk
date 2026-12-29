import assert from "node:assert/strict";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { setupStudio } from "./studio-fixture.js";

test("a private dashboard returns to the same page after Milk login, then offers a read-only public view", async t => {
  const { page, origin, browser, password, post, modal, shot, button, mobile, desktop } = await setupStudio(t);
  const viewer = await browser.newPage({ baseURL: origin, viewport: mobile });
  const guest = await browser.newPage({ baseURL: origin, viewport: desktop });
  viewer.setDefaultTimeout(7500);
  guest.setDefaultTimeout(7500);
  const { token } = await post("invites", { email: "lou@example.org" });
  const joined = await guest.request.post("/api/join", {
    data: { name: "Lou", email: "lou@example.org", token, password }, headers: { origin },
  });
  assert.equal(joined.status(), 200);
  await page.goto("/");
  await page.getByRole("button", { name: /^Comptoir/ }).click();
  await expect(page.getByText("Privé · Connexion Milk")).toBeVisible();
  await page.getByLabel("Adresse de l’application").fill("ventes");
  await shot("private-starter");
  await button("Créer et ouvrir").click();
  const url = "/apps/ventes";
  const dashboard = page.frameLocator("iframe");
  await expect(dashboard.locator("#name")).toHaveText("Camille");
  await dashboard.locator("#new").click();
  await dashboard.locator('[name="libelle"]').fill("Commande test");
  await dashboard.locator('[name="montant"]').fill("22");
  await dashboard.locator("#save").click();
  await expect(dashboard.locator("#rows")).toContainText("Commande test");
  await guest.goto(url);
  await expect(guest.getByRole("heading", { name: "Application indisponible" })).toBeVisible();
  await expect(guest.locator("iframe")).toHaveCount(0);
  await viewer.goto(url);
  await expect(viewer.getByText(/Application privée/)).toBeVisible();
  await expect(viewer.locator("iframe")).toHaveCount(0);
  await viewer.locator('[name="email"]').fill("camille@example.org");
  await viewer.locator('[name="password"]').fill(password);
  await viewer.getByRole("button", { name: "Se connecter" }).click();
  await expect(viewer.frameLocator("iframe").locator("#rows")).toContainText("Commande test");
  await expect(viewer).toHaveURL(origin + url);
  await viewer.context().clearCookies();
  await viewer.goto(url);
  await expect(viewer.getByText(/Application privée/)).toBeVisible();
  await page.goto("/studio/ventes");
  await button("Privé").click();
  await expect(page.getByText("Privé · Connexion Milk")).toBeVisible();
  await shot("access-private");
  await button("Rendre publique").click();
  await expect(modal.getByText(/Aucune donnée de la base/)).toBeVisible();
  const sales = modal.getByRole("group", { name: "ventes" });
  for (const column of ["centimes", "jour", "canal", "libelle"]) await sales.getByLabel(column).check();
  await expect(modal.getByText("4 colonnes publiques")).toBeVisible();
  await shot("access-grant");
  await page.setViewportSize(mobile);
  await shot("access-grant-mobile");
  await button("Confirmer l’accès public").click();
  await expect(button("Public")).toBeVisible();
  await shot("access-public-mobile");
  await page.setViewportSize(desktop);
  await expect(page.getByRole("link", { name: "Voir comme un visiteur" })).toHaveAttribute("href", origin + url + "?visiteur");
  await shot("access-public");
  for (const user of [viewer, guest]) {
    await user.reload();
    const publicPage = user.frameLocator("iframe");
    await expect(publicPage.locator("#rows")).toContainText("Commande test");
    await expect(publicPage.locator("#name")).toHaveText("Visiteur");
    await expect(publicPage.locator("#new")).toBeHidden();
    await expect(publicPage.locator('[data-view="history"]')).toBeHidden();
    await expect(publicPage.locator("#rows button")).toHaveCount(0);
    await expect(user.getByRole("link", { name: "Modifier l’application" })).toHaveCount(0);
  }
  // A member whose session expires gets a new anonymous frame. A stale
  // member port must never continue operating on behalf of the visitor.
  for (const unauthorized of [false, true]) {
    const member = await browser.newPage({ baseURL: origin, storageState: await page.context().storageState() });
    await member.goto(url);
    await expect(member.frameLocator("iframe").locator("#name")).toHaveText("Camille");
    await member.context().clearCookies();
    if (unauthorized) await member.route("**/api/me", route =>
      route.fulfill({ status: 401, json: { error: { code: "EXPIRED", message: "Session expirée" } } }), { times: 1 });
    await member.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(member.frameLocator("iframe").locator("#name")).toHaveText("Visiteur");
    await expect(member.frameLocator("iframe").locator("#new")).toBeHidden();
    await expect(member.locator("iframe")).toHaveCount(1);
    await member.close();
  }
  await button("Rendre privée").click();
  await modal.getByRole("button", { name: "Rendre privée" }).click();
  await expect(button("Privé")).toBeVisible();
  await viewer.frameLocator("iframe").locator("#refresh").click();
  await expect(viewer.locator("iframe")).toHaveCount(0);
  await viewer.reload();
  await expect(viewer.getByText(/Application privée/)).toBeVisible();
  await guest.reload();
  await expect(guest.getByRole("heading", { name: "Application indisponible" })).toBeVisible();
});

test("blank projects open in the visual editor as a private draft without an agent", async t => {
  const { page, button, shot, modal, mobile } = await setupStudio(t);
  await page.goto("/");
  await expect(button("Créer une app vierge")).toBeVisible();
  await shot("new-project");
  await expect(page.getByText("Décrire mon application")).toHaveCount(0);
  await page.setViewportSize(mobile);
  await button("Créer une app vierge").click();
  const title = "Le tableau <test> & équipe";
  await page.getByLabel("Nom de l’application").fill(title);
  await page.getByLabel("Adresse de l’application").fill("atelier");
  await shot("new-blank-mobile");
  await button("Créer et modifier").click();
  await expect(page).toHaveURL(/\/studio\/atelier\?revision=.+#editeur$/);
  await expect(modal).toBeVisible();
  const canvas = page.frameLocator('iframe[title="Maquette de l’application"]');
  await expect(canvas.locator("h1")).toHaveText(title);
  await expect(canvas.locator("script")).toHaveCount(0);
  const data = await (await page.request.get("/api/apps/atelier")).json();
  assert.equal(data.version, 0);
  assert.equal(data.revisions[0].preview, true);
  assert.equal((await page.request.get("/api/public/atelier")).status(), 404);
});
