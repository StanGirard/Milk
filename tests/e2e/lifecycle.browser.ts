import assert from "node:assert/strict";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { setupStudio } from "./studio-fixture.js";

test("the owner deletes a live project from the library and an unpublished project without choosing a draft", async t => {
  const { page, post, button, modal, shot, origin } = await setupStudio(t);
  const draft = await post("starters", { template: "stock", slug: "stock-test", mode: "draft" });
  await post("apps/stock-test/drafts", { version: 0, revisionId: draft.revisionId, storage: { visibility: "team" } });
  await post("starters", { template: "stock", slug: "stock-live", mode: "publish" });
  const deletes: string[] = [];
  page.on("request", r => {
    if (r.method() === "DELETE") deletes.push(new URL(r.url()).pathname);
  });
  async function confirm(slug: string, failOnce = false) {
    const input = modal.getByLabel("Saisissez " + slug + " pour confirmer");
    const submit = button("Supprimer définitivement");
    await expect(input).toBeFocused();
    await input.fill("Stock de l’atelier");
    await expect(submit).toBeDisabled();
    await input.fill(slug);
    await expect(submit).toBeEnabled();
    if (failOnce) {
      await page.route("**/api/apps/" + slug, route => route.fulfill({
        status: 503, json: { error: { code: "DELETE_FAILED", message: "Database unavailable" } },
      }), { times: 1 });
      await submit.click();
      await expect(modal.getByRole("alert")).toContainText("L’application est conservée");
      await expect(input).toHaveValue(slug);
      await expect(submit).toBeEnabled();
      assert.equal((await page.request.get("/api/apps/" + slug)).status(), 200);
    }
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "DELETE"),
      submit.click(),
    ]);
    assert.equal(response.status(), 200);
    assert.deepEqual(response.request().postDataJSON(), { confirm: slug });
    await expect(modal).toHaveCount(0);
    assert.equal((await page.request.get("/api/apps/" + slug)).status(), 404);
  }

  await page.goto("/");
  const card = page.locator("article.card").filter({ has: page.locator('a[href="/studio/stock-live"]') });
  const remove = card.getByRole("button", { name: /Supprimer/ });
  await expect(remove).toBeVisible();
  await shot("delete-library");
  await remove.click();
  await expect(modal).toContainText("stock-live");
  await button("Annuler").click();
  await expect(remove).toBeFocused();
  assert.deepEqual(deletes, []);

  await page.setViewportSize({ width: 320, height: 640 });
  await button("Afficher en liste").click();
  await shot("delete-list-small");
  await remove.click();
  await shot("delete-confirmation-small");
  await confirm("stock-live", true);
  await expect(card).toHaveCount(0);
  await expect(button("Afficher en liste")).toHaveAttribute("aria-pressed", "true");
  assert.equal((await page.request.get("/api/apps/stock-test")).status(), 200);
  await page.locator('a.manage[href="/studio/stock-test"]').click();
  await expect(page.getByRole("heading", { name: /Choisir un brouillon/ })).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);
  await button("Supprimer").click();
  await confirm("stock-test");
  await expect(page).toHaveURL(origin + "/");
  await expect(page.getByRole("heading", { name: "Votre première application" })).toBeVisible();
  assert.deepEqual(deletes, ["/api/apps/stock-live", "/api/apps/stock-live", "/api/apps/stock-test"]);
});
