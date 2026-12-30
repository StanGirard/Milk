import assert from "node:assert/strict";
import { test } from "node:test";
import * as playwright from "@playwright/test";
import { installation, random } from "../composition/installation.mjs";

const { expect } = playwright;
// Engines disagree on the Origin header they send. Chromium alone cannot tell
// whether people on Safari and Firefox are able to sign up or change anything.
const engines = (process.env.MILK_ENGINES ?? "firefox,webkit").split(",");

test("signup, sign-in and writes work in " + engines.join(" and "), async t => {
  const { origin, bootstrap } = await installation(t, { signup: true });
  const first = await fetch(origin + "/api/join", {
    method: "POST", headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: bootstrap, name: "Camille", email: "camille@example.org", password: random() }),
  });
  assert.equal(first.status, 200);

  for (const engine of engines) {
    await t.test(engine, async t => {
      const browser = process.env.MILK_ENGINE_WS
        ? await playwright[engine].connect(process.env.MILK_ENGINE_WS) : await playwright[engine].launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ baseURL: origin, viewport: { width: 390, height: 844 }, locale: "fr-FR" });
      const button = name => page.getByRole("button", { name, exact: true });
      const email = engine + "@example.org";
      const password = random();
      const slug = "notes-" + engine;

      await page.goto("/register?modele=conges");
      await page.getByLabel("Nom de l’organisation").fill("Studio " + engine);
      await page.getByLabel("Pseudo").fill("lou_42");
      await page.locator("[name=email]").fill(email);
      await page.locator("[name=password]").fill(password);
      await button("Créer mon organisation").click();
      // A template picked from the front page opens its form without creating a project.
      await expect(page.getByLabel("Adresse de l’application")).toHaveValue(/^conges-/);
      await expect(page).toHaveURL(origin + "/");
      await button("Retour").click();
      await expect(page.getByRole("heading", { name: "Partir d’un modèle" })).toBeVisible();

      await page.getByRole("button", { name: /^Signal/ }).click();
      await page.getByLabel("Adresse de l’application").fill(slug);
      await button("Créer et ouvrir").click();
      await expect(page).toHaveURL(origin + "/apps/" + slug);
      // The frame itself is issued by a POST, then loads through the SDK port.
      await expect(page.frameLocator("iframe").getByRole("heading").first()).toBeVisible();
      await button("Options Milk").click();
      await expect(page.getByRole("status").filter({ hasText: "Connecté" })).toBeVisible();

      // Firefox drops a CSP path that is too long. The HTML and SDK can still
      // load while the site's own JS modules are blocked. Check a dynamic value.
      const linkPassword = random();
      await page.goto("/studio/" + slug + "#acces");
      await button("Partager avec un mot de passe").click();
      await page.getByLabel("Mot de passe du lien").fill(linkPassword);
      await button("Protéger le lien").click();
      await expect(button("Protégé")).toBeVisible();
      await page.context().clearCookies();
      await page.goto("/apps/" + slug);
      await page.getByLabel("Mot de passe du lien").fill(linkPassword);
      await button("Ouvrir l’application").click();
      await expect(page.frameLocator("iframe").locator("#time")).toContainText("UTC");
      await button("Options Milk").click();
      await button("Verrouiller le lien").click();
      await expect(page.getByLabel("Mot de passe du lien")).toBeVisible();
      // The real server applies its content policy to the front page.
      await page.addInitScript(() => addEventListener("securitypolicyviolation", event => { (window.blocked ??= []).push(event.violatedDirective + " " + event.blockedURI); }));
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Une brique. Mille outils." })).toBeVisible();
      await expect(page.locator("[data-scene=ready], [data-scene=flat]")).toBeVisible({ timeout: 30000 });
      // Its apps run in the same sandbox and policy as published ones.
      await page.locator("[data-demo=stock] .pane").evaluate(pane => pane.scrollIntoView({ block: "center" }));
      await expect(page.locator("[data-demo=stock]")).toHaveAttribute("data-full", "true", { timeout: 30000 });
      await page.frameLocator("[data-demo=stock] iframe").getByRole("button", { name: "Ranger une pièce : Patins de frein" }).click();
      await expect(page.frameLocator("[data-demo=stock] iframe").getByText("Vous avez rangé 1 × patins de frein")).toBeVisible();
      expect(await page.evaluate(() => [window.blocked ?? [], document.fonts.check("1em 'Bricolage Grotesque Variable'")])).toEqual([[], true]);
      await page.getByRole("link", { name: "Se connecter" }).first().click();
      await page.locator("[name=email]").fill(email);
      await page.locator("[name=password]").fill(password);
      await button("Se connecter").click();
      await expect(page.getByRole("link", { name: /Signal/ }).first()).toBeVisible();
      await page.getByRole("button", { name: /^Supprimer / }).click();
      await page.getByLabel("Saisissez " + slug + " pour confirmer").fill(slug);
      await button("Supprimer définitivement").click();
      await expect(page.getByRole("heading", { name: "Votre première application" })).toBeVisible();
      assert.equal((await page.request.get("/api/apps/" + slug)).status(), 404);
    });
  }
});
