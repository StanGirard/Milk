// After npm run build: node --test apps/control/tests/home.browser.mjs
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { chromium, expect as standard } from "@playwright/test";
import { preview } from "vite";

// Without a graphics card the first pictures take a while.
const expect = standard.configure({ timeout: 20000 });
const open = { signup: true, google: false, email: false, domains: false };
const sizes = { desktop: { width: 1280, height: 800 }, phone: { width: 320, height: 640 } };

async function visit(t, { options = open, size = "desktop", before, ...context } = {}) {
  const server = await preview({
    configFile: false, build: { outDir: resolve("dist/web") }, preview: { host: "127.0.0.1", port: 0 },
  });
  t.after(() => server.close());
  const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL: server.resolvedUrls.local[0], viewport: sizes[size], locale: "fr-FR",
    hasTouch: size === "phone", isMobile: size === "phone", ...context,
  });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.route("**/api/*", route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/me") return route.fulfill({ json: { user: null, isAdmin: false } });
    if (pathname === "/api/options" && options) return route.fulfill({ json: options });
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND", message: "" } } });
  });
  await before?.(page);
  await page.goto("/");
  const shot = async name => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (!process.env.CONTROL_SCREENSHOTS) return;
    await mkdir(process.env.CONTROL_SCREENSHOTS, { recursive: true, mode: 0o700 });
    await page.screenshot({ path: join(process.env.CONTROL_SCREENSHOTS, `home-${size}-${name}.png`) });
  };
  return {
    page, shot,
    title: page.getByRole("heading", { name: "Tout part du lait." }),
    story: page.locator("[data-scene]"),
    link: name => page.getByRole("link", { name, exact: true }),
  };
}

for (const size of ["desktop", "phone"]) {
  test("an open installation introduces itself on " + size, async t => {
    const { page, shot, title, story, link } = await visit(t, { size });
    await expect(title).toBeVisible();
    await expect(page).toHaveTitle(/^Milk · /);
    await expect(story).toHaveAttribute("data-scene", "ready", { timeout: 30000 });
    await shot("top");

    // Each screen fades in as its product comes forward.
    const cheese = page.getByRole("heading", { name: "Du fromage." });
    const screen = cheese.locator("xpath=ancestor::section");
    await expect(screen).toHaveCSS("opacity", "0");
    await cheese.scrollIntoViewIfNeeded();
    await page.evaluate(() => scrollTo(0, innerHeight * 2));
    await expect(screen).toHaveCSS("opacity", "1");
    await shot("cheese");
    await page.getByRole("heading", { name: "La recette" }).scrollIntoViewIfNeeded();
    await expect(page.getByText("claude mcp add")).toContainText(new URL(page.url()).origin + "/mcp");
    await shot("recipe");

    await page.evaluate(() => scrollTo(0, 0));
    await link("Se connecter").first().click();
    await expect(page.getByRole("heading", { name: "Se connecter" })).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    await link("Accueil Milk").click();
    await link("Créer mon organisation").first().click();
    await expect(page.getByLabel("Nom de l’organisation")).toBeVisible();
    await expect(page).toHaveURL(/\/register$/);
  });
}

test("reduced motion shows a still scene", async t => {
  const { page, story } = await visit(t, { reducedMotion: "reduce" });
  await expect(story).toHaveAttribute("data-scene", "ready", { timeout: 30000 });
  await page.waitForTimeout(800);
  const first = await page.screenshot();
  await page.waitForTimeout(400);
  assert.ok(first.equals(await page.screenshot()));
});

test("the covers take over when the graphics context is lost", async t => {
  const { page, story } = await visit(t);
  await expect(story).toHaveAttribute("data-scene", "ready", { timeout: 30000 });
  await page.evaluate(() => document.querySelector("canvas").getContext("webgl2").getExtension("WEBGL_lose_context").loseContext());
  await expect(story).toHaveAttribute("data-scene", "flat");
  await expect(page.locator(".story section").nth(3)).toHaveCSS("opacity", "1");
});

const withoutScene = {
  "WebGL is unavailable": page => page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; }),
  "the scene fails to load": page => page.route("**/assets/scene-*.js", route => route.abort()),
};
for (const [reason, before] of Object.entries(withoutScene)) {
  test("the page stays complete when " + reason, async t => {
    const { page, shot, title, story, link } = await visit(t, { before });
    await expect(story).toHaveAttribute("data-scene", "flat");
    await expect(title).toBeVisible();
    await expect(link("Créer mon organisation").first()).toBeVisible();
    const butter = page.locator("section", { has: page.getByRole("heading", { name: "On en fait du beurre." }) });
    await butter.scrollIntoViewIfNeeded();
    await expect(butter.locator("svg.cover")).toBeVisible();
    await expect(butter).toHaveCSS("opacity", "1");
    await shot("flat-" + reason.split(" ").at(-1));
  });
}

for (const [name, options] of Object.entries({ "signup is closed": { ...open, signup: false }, "the server has no options": null })) {
  test("the front page asks for a sign-in when " + name, async t => {
    const { page, title } = await visit(t, { options });
    await expect(page.getByRole("heading", { name: "Se connecter" })).toBeVisible();
    await expect(page.getByLabel("Adresse e-mail")).toBeVisible();
    await expect(title).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Accueil Milk" })).toHaveCount(0);
  });
}
