import assert from "node:assert/strict";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { setupStudio } from "./studio-fixture.js";

test("entering Access rechecks direct roles changed elsewhere without a new publication", async t => {
  const { page, browser, origin, password, post, button, mobile } = await setupStudio(t);
  const colleague = await browser.newPage({ baseURL: origin, viewport: mobile });
  const email = "lou@example.test";
  const { token } = await post("invites", { email });
  const joined = await colleague.request.post("/api/join", {
    data: { name: "Lou", email, token, password }, headers: { origin },
  });
  assert.equal(joined.status(), 200);
  const { user } = await joined.json();
  await post("starters", { template: "comptoir", slug: "caisse", mode: "publish" });
  const path = "/api/apps/caisse";
  const grant = path + "/members/" + user.id;
  const headers = { origin };
  assert.equal((await page.request.put(grant, { headers, data: { role: "editor" } })).status(), 200);
  await page.goto("/studio/caisse");
  await expect(page.getByText("2 accès directs")).toBeVisible();

  // The owner removed this role outside the open Studio tab.
  assert.equal((await page.request.delete(grant, { headers, data: {} })).status(), 200);
  assert.equal((await colleague.request.get(path)).status(), 404);
  await button("Accès").click();
  const member = page.getByLabel("Membre", { exact: true });
  await member.selectOption(user.id);
  const result = page.locator(".share-result");
  await expect(result).toContainText("Lou n’a pas accès avec ce compte Milk.");
  await expect(button("Copier le lien privé")).toHaveCount(0);
  await expect(button("Retirer")).toHaveCount(0);

  await button("Versions").click();
  assert.equal((await page.request.put(grant, { headers, data: { role: "viewer" } })).status(), 200);
  await button("Accès").click();
  await expect(member).toHaveValue(user.id);
  await expect(result).toContainText("Lou peut ouvrir la v1 · Utilisateur");
  await expect(result.locator(".copy code")).toHaveText(origin + "/apps/caisse");
  assert.equal((await (await colleague.request.get(path)).json()).role, "viewer");
});

test("the owner gives a colleague the live link and can distinguish partial and complete member revocation", async t => {
  const { page, browser, origin, password, post, modal, button, shot, mobile } = await setupStudio(t);
  const colleague = await browser.newPage({ baseURL: origin, viewport: mobile });
  const email = "lou@example.test";
  const { token } = await post("invites", { email });
  const joined = await colleague.request.post("/api/join", {
    data: { name: "Lou", email, token, password }, headers: { origin },
  });
  assert.equal(joined.status(), 200);
  const { user } = await joined.json();
  const app = await post("starters", { template: "comptoir", slug: "caisse", mode: "publish" });
  const draft = await post("apps/caisse/drafts", { version: app.version, revisionId: app.revisionId, storage: { visibility: "team" } });
  const path = "/api/apps/caisse";
  const stable = origin + "/apps/caisse";
  assert.equal((await colleague.request.get(path)).status(), 404);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/studio/caisse?revision=" + draft.revisionId + "#acces");
  const member = page.getByLabel("Membre", { exact: true });
  const role = page.getByLabel("Rôle", { exact: true });
  const copy = button("Copier le lien privé");
  const result = page.locator(".share-result");
  const confirm = (name: string) => modal.getByRole("button", { name, exact: true }).click();
  await member.selectOption(user.id);
  await expect(role).toHaveValue("viewer");
  await expect(result).toContainText("Lou n’a pas accès avec ce compte Milk.");
  await expect(copy).toHaveCount(0);
  await button("Accorder l’accès").click();
  await expect(modal).toContainText("modifier les données partagées");
  await expect(modal).toContainText("Aucun e-mail");
  assert.equal((await colleague.request.get(path)).status(), 404);
  await confirm("Accorder l’accès");
  await expect(copy).toBeVisible();
  await expect(result).toContainText("Lou peut ouvrir la v1 · Utilisateur");
  await expect(result).toContainText("Aucun e-mail envoyé");
  await expect(page.getByLabel("Révision de travail")).toHaveValue(draft.revisionId);
  await copy.click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(copied, stable);
  await shot("member-link");
  for (const width of [320, 390, 728]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(copy).toBeInViewport();
    await shot("member-link-" + width);
  }
  await colleague.goto(copied);
  await expect(colleague.frameLocator("iframe").locator("#name")).toHaveText("Lou");
  const viewer = await (await colleague.request.get(path)).json();
  assert.equal(viewer.role, "viewer");
  assert.deepEqual(viewer.members, []);
  assert.deepEqual(viewer.revisions, []);
  assert.equal((await colleague.request.post(path + "/frame", {
    data: { revisionId: draft.revisionId }, headers: { origin },
  })).status(), 403);
  await role.selectOption("editor");
  await button("Modifier le rôle").click();
  await expect(modal).toContainText("préparer des brouillons");
  await confirm("Modifier le rôle");
  await expect(result).toContainText("Lou peut ouvrir la v1 · Éditeur");
  await button("Ouvrir à l’organisation").click();
  await confirm("Ouvrir à l’organisation");
  await expect(result).toContainText("accès Utilisateur par l’organisation");
  await button("Retirer").click();
  await expect(modal).toContainText("L’accès Utilisateur reste actif par l’organisation");
  await expect(modal).toContainText("Le Studio et les brouillons ne seront plus accessibles");
  await shot("member-remove-partial");
  await confirm("Retirer");
  await expect(result).toContainText("Accès par l’organisation");
  await expect(copy).toBeVisible();
  await expect(button("Ajouter un accès individuel")).toBeVisible();
  assert.equal((await (await colleague.request.get(path)).json()).role, "viewer");
  await button("Retirer l’accès collectif").click();
  await confirm("Retirer l’accès collectif");
  await expect(result).toContainText("Lou n’a pas accès avec ce compte Milk.");
  await expect(copy).toHaveCount(0);
  assert.equal((await colleague.request.get(path)).status(), 404);
  await colleague.reload();
  await expect(colleague.getByRole("heading", { name: "Application indisponible" })).toBeVisible();
  await expect(colleague.locator("iframe")).toHaveCount(0);

  await page.getByText("Invités par e-mail", { exact: true }).click();
  await page.getByRole("link", { name: "Ouvrir les services" }).click();
  await expect(page.getByRole("heading", { name: "Services de l’application" })).toBeVisible();
  await page.goBack();
  await expect(member).toHaveValue(user.id);
  await expect(page).toHaveURL(origin + "/studio/caisse?revision=" + draft.revisionId + "#acces");

  await post("starters", { template: "comptoir", slug: "preparation", mode: "draft" });
  await page.goto("/studio/preparation#acces");
  await member.selectOption(user.id);
  await expect(role).toHaveValue("editor");
  await expect(role.locator("option")).toHaveCount(1);
  await button("Accorder l’accès").click();
  await confirm("Accorder l’accès");
  await expect(result).toContainText("Lou peut préparer des brouillons · Éditeur");
  await expect(page.locator(".sharing .copy")).toHaveCount(0);
  await expect(button("Rendre publique")).toHaveCount(0);
});
