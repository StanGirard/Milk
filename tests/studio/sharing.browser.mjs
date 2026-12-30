import { test } from "node:test";
import { expect } from "@playwright/test";
import { fixture } from "./fixture.mjs";

const path = "/api/apps/signal";

test("the owner sees guest and protected access remaining at the same address", async t => {
  const { page, state, button, shot, baseURL } = await fixture(t, true);
  const member = { id: "b", name: "Léa Martin", email: "lea@example.test", role: "editor" };
  state.app.members.push(member);
  Object.assign(state.app, { public: true, passwordProtected: true });
  await page.route("**" + path + "/guests", route => route.fulfill({ json: {
    ready: true, guests: [{ id: "guest", name: "Léa", email: member.email, lastLogin: null }],
  } }));
  await page.route("**" + path + "/public-access", route => route.fulfill({ json: {
    version: 2, revisionId: "current", shareId: "6461bd7e-da6e-4e31-b512-f7b10633e48c",
    fields: { pistes: ["nom"] }, available: { pistes: ["nom"] }, passwordProtected: true,
  } }));
  await page.goto("/studio/signal#acces");
  await page.getByLabel("Membre", { exact: true }).selectOption(member.id);
  const result = page.locator(".share-result");
  await expect(result).toContainText("Éditeur");
  await expect(result).toContainText("identité distincte");
  await expect(result).toContainText("visiteurs en lecture seule");
  await expect(button("Copier le lien privé")).toHaveCount(0);
  await expect(result.locator(".copy code")).toHaveText(baseURL + "apps/signal");
  await page.getByText("Invités par e-mail", { exact: true }).click();
  await expect(page.locator(".guest-directory .copy code")).toHaveText(baseURL + "acces/signal");
  const modal = page.getByRole("dialog");
  await button("Révoquer").click();
  await expect(modal).toContainText("Le compte Milk associé à cette adresse conserve son accès.");
  await page.keyboard.press("Escape");
  await button("Désactiver le lien protégé").click();
  await expect(modal).toContainText("Les invités garderont leur page de connexion séparée");
  await page.keyboard.press("Escape");
  await button("Retirer").click();
  await expect(modal).toContainText("identité distincte");
  await expect(modal).toContainText("visiteurs en lecture seule");
  await shot("member-other-grants");
  await modal.getByRole("button", { name: "Retirer" }).click();
  await expect(result).toContainText("n’a pas accès avec ce compte Milk");
  await expect(result).toContainText("identité distincte");
  await expect(result.locator(".copy")).toHaveCount(0);
  await expect(button("Copier le lien protégé")).toBeVisible();
});

test("incomplete access checks and a denied grant never announce a private link", async t => {
  const { page, state, button } = await fixture(t);
  state.fail[path + "/audience"] = 503;
  state.fail[path + "/public-access"] = 503;
  state.fail[path + "/members/b"] = 403;
  await page.goto("/studio/signal#acces");
  await page.getByLabel("Membre", { exact: true }).selectOption("b");
  const result = page.locator(".share-result");
  await expect(result).toContainText("Accès collectif à vérifier.");
  await expect(result).toContainText("Visibilité du lien visiteur à vérifier.");
  await button("Accorder l’accès").click();
  const modal = page.getByRole("dialog");
  await modal.getByRole("button", { name: "Accorder l’accès" }).click();
  await expect(modal.getByRole("alert")).toContainText("Accès refusé");
  await page.keyboard.press("Escape");
  await expect(result.locator(".copy")).toHaveCount(0);
  expect(state.app.members).toHaveLength(1);
  delete state.fail[path + "/members/b"];
  await button("Accorder l’accès").click();
  await modal.getByRole("button", { name: "Accorder l’accès" }).click();
  await expect(result).toContainText("Utilisateur");
  await expect(result.locator(".copy")).toHaveCount(0);
  state.fail = {};
  await button("Actualiser").click();
  await expect(button("Copier le lien privé")).toBeVisible();
});
