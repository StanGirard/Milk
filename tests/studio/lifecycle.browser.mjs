import { test } from "node:test";
import { expect } from "@playwright/test";
import { fixture } from "./fixture.mjs";

const path = "/api/apps/signal";

test("owner deletes with the keyboard after typing the slug", async (t) => {
  const { page, state, button, shot } = await fixture(t);
  await page.goto("/studio/signal");
  await button("Accès").click();
  await expect(page.getByText("Propriété et suppression")).toBeVisible();
  await shot("lifecycle");
  const open = page.getByRole("button", { name: "Supprimer", exact: true });
  await open.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Supprimer l’application ?" });
  await expect(dialog).toContainText("Aucune restauration n’est possible.");
  // Escape cancels and returns to the control that opened the dialog.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
  await page.keyboard.press("Enter");
  const input = dialog.getByLabel("Saisissez signal pour confirmer");
  const submit = dialog.getByRole("button", { name: "Supprimer définitivement" });
  await expect(input).toBeFocused();
  await page.keyboard.type("Signal");
  await expect(submit).toBeDisabled();
  await page.keyboard.press("Enter");
  await input.fill("signal");
  await expect(submit).toBeEnabled();
  await shot("lifecycle-delete");
  expect(state.deleted).toBe(undefined);

  state.fail[path] = 503;
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(submit).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("Service indisponible");
  await expect(input).toHaveValue("signal");
  state.fail = {};
  await input.press("Enter");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Votre première application" })).toBeVisible();
  expect(state.deleted).toBe(true);
});

test("owner transfers to an active member and stays an editor", async (t) => {
  const { page, state, button, shot } = await fixture(t);
  await page.goto("/studio/signal");
  await button("Accès").click();
  await button("Transférer").click();
  const dialog = page.getByRole("dialog", { name: "Transférer la propriété" });
  await expect(dialog).toContainText("supprime les accès invités et le lien visiteur");
  await expect(dialog).toContainText("Les tâches seront suspendues");
  const target = dialog.getByLabel("Nouveau propriétaire");
  // Neither the current owner nor inactive members can be chosen.
  await expect(target.locator("option")).toHaveText(["Choisir un membre actif", "Léa Martin · lea@example.test"]);
  await expect(target).toBeFocused();
  const submit = dialog.getByRole("button", { name: "Transférer" });
  await expect(submit).toBeDisabled();
  await target.selectOption("b");
  await shot("lifecycle-transfer");
  await submit.click();
  await expect(page.getByText("Propriété transférée à Léa Martin.")).toBeVisible();
  await expect(page.getByText("Studio · Éditeur")).toBeVisible();
  await expect(button("Accès")).toHaveCount(0);
  await expect(page.getByText("Propriété et suppression")).toHaveCount(0);
  expect(state.owner).toBe("b");
});

test("an administrator takes over a hidden app only while its owner is inactive", async (t) => {
  const { page, state, button, shot } = await fixture(t);
  Object.assign(state.app, { role: "editor", ownerName: "Camille Petit" });
  state.fail[path] = 404;
  await page.goto("/studio/signal");
  await expect(page.getByText("Accès refusé ou ressource indisponible.")).toBeVisible();
  await expect(button("Transférer")).toHaveCount(0);

  state.app.ownerDisabled = true;
  await page.reload();
  await expect(page.getByText("Le compte de Camille Petit est désactivé")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Studio" })).toHaveCount(0);
  await shot("lifecycle-takeover");
  await button("Transférer").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nouveau propriétaire").selectOption("b");
  await dialog.getByRole("button", { name: "Transférer" }).click();
  await expect(page.getByText("Propriété transférée à Léa Martin.")).toBeVisible();
  await expect(page.locator("#content").getByRole("link", { name: "Mes applications" })).toBeVisible();

  state.app.ownerDisabled = true;
  await page.reload();
  await button("Transférer").click();
  await dialog.getByLabel("Nouveau propriétaire").selectOption("a");
  await dialog.getByRole("button", { name: "Transférer" }).click();
  await expect(page.getByText("Studio · Propriétaire")).toBeVisible();
  await expect(page.getByText("Propriété transférée à Lou Bernard.")).toBeVisible();

  state.isAdmin = false;
  state.fail[path] = 404;
  state.app.ownerDisabled = true;
  state.requests.length = 0;
  await page.reload();
  await expect(page.getByText("Accès refusé ou ressource indisponible.")).toBeVisible();
  expect(state.requests).not.toContain("/api/admin/apps");
});

for (const role of ["viewer", "editor"]) {
  test("an administrator with the " + role + " role sees the inactive owner at 320 px", async (t) => {
    const { page, state, button, shot } = await fixture(t, true);
    await page.setViewportSize({ width: 320, height: 568 });
    Object.assign(state.app, { role, ownerName: "Camille Petit", ownerDisabled: true });
    state.app.name = "Suivi des candidatures internationales";
    await page.goto("/studio/signal");
    await expect(page.getByText("Le compte de Camille Petit est désactivé")).toBeVisible();
    await expect(page.getByRole("link", { name: /^Ouvrir/ })).toBeVisible();
    await expect(page.getByLabel("Section du Studio")).toHaveCount(role === "editor" ? 1 : 0);
    await shot("lifecycle-320-" + role);
    for (const [label, title] of [["Transférer", "Transférer la propriété"], ["Supprimer", "Supprimer l’application ?"]]) {
      await button(label).tap();
      const dialog = page.getByRole("dialog", { name: title });
      await expect(dialog.locator("form")).toBeVisible();
      await shot("lifecycle-320-" + role + "-" + label);
      expect(await dialog.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const form = element.querySelector("form").getBoundingClientRect();
        const inside = [...element.querySelectorAll("form :is(button, input, select)")].every((control) => {
          const { left, right, height } = control.getBoundingClientRect();
          return left >= form.left && right <= form.right && height >= 40;
        });
        return inside && element.scrollWidth <= element.clientWidth && box.left >= 0 && box.right <= innerWidth;
      })).toBe(true);
      await dialog.getByRole("button", { name: "Annuler" }).tap();
      await expect(dialog).toHaveCount(0);
    }
  });
}
