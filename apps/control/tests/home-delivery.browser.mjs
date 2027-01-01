// After npm run build: node --test apps/control/tests/home-delivery.browser.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { installation, random } from "../../../tests/composition/installation.mjs";

test("the built portal serves a readable public home and hydrates it in place", async t => {
  const { origin, bootstrap } = await installation(t, { signup: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const options = { baseURL: origin, locale: "fr-FR", reducedMotion: "reduce" };
  for (const width of [1280, 360]) {
    const page = await browser.newPage({ ...options, viewport: { width, height: 800 }, javaScriptEnabled: false });
    const response = await page.goto("/?from=ignored");
    assert.equal(response.status(), 200);
    assert.match(response.headers()["content-security-policy"], /frame-ancestors 'none'/);
    await expect(page.locator("head title")).toHaveCount(1);
    await expect(page).toHaveTitle(/^Milk · /);
    await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", origin + "/");
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", origin + "/preview.jpg");
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1, name: /Une brique\. Mille outils\s*\./ })).toBeVisible();
    await expect(page.locator("main")).toContainText("applications internes");
    await expect(page.getByRole("link", { name: "Se connecter" }).first()).toHaveAttribute("href", "/login");
    await expect(page.locator(".choices a")).toHaveAttribute("href", "/register");
    await expect(page.getByRole("link", { name: "Créer mon inventaire" })).toHaveAttribute("href", "/register?modele=stock");
    await expect(page.getByRole("button", { name: "Essayer la démo" })).toHaveCount(0);
    await expect(page.locator("code")).toContainText(origin + "/downloads/milk-cli.tgz");
    const poster = page.locator(".print-hero img");
    assert.ok(await poster.evaluate(img => img.complete && img.naturalWidth > 0));
    assert.equal(await poster.evaluate(img => img.currentSrc.includes("prairie-mobile-")), width === 360);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.close();
  }

  const page = await browser.newPage(options);
  const errors = [], requests = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => requests.push(new URL(request.url()).pathname));
  const chunk = Promise.withResolvers();
  await page.route("**/assets/home-*.js", async route => { await chunk.promise; await route.continue(); });
  await page.goto("/", { waitUntil: "commit" });
  const headline = await page.locator("h1").elementHandle();
  assert.ok(await headline.isVisible());
  assert.ok(!requests.some(path => path.startsWith("/demo/")));
  chunk.resolve();
  const calendar = page.frameLocator(".stage[data-demo=conges] iframe");
  // Software rendering of the first 3D frame can delay the calendar's modules on CI.
  await expect(calendar.getByRole("status")).toHaveText("Cliquez sur vos jours d’absence.", { timeout: 20000 });
  await calendar.getByRole("button", { name: "Mois suivant" }).click();
  assert.ok(await headline.evaluate(node => node === document.querySelector("h1")));
  await expect(page.locator("head title")).toHaveCount(1);
  assert.ok(!requests.some(path => path.startsWith("/api/")));
  assert.deepEqual(errors, []);

  // The same address with a real session must keep the private portal flow.
  const signedIn = await page.request.post("/api/join", {
    headers: { origin }, data: { name: "Lou", email: "lou@example.test", password: random(), token: bootstrap },
  });
  assert.equal(signedIn.status(), 200);
  const session = page.waitForResponse(origin + "/api/me");
  const dashboard = await page.goto("/");
  assert.doesNotMatch(await dashboard.text(), /data-home|<h1/);
  assert.equal((await (await session).json()).user.name, "Lou");
  await expect(page.locator(".home")).toHaveCount(0);
});
