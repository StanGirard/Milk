// After npm run build: node --test apps/control/tests/home.browser.mjs
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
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
  // The real server adds these files. The apps and the SDK are the shipped ones.
  await page.route("**/sdk.js", route => route.fulfill({ path: "dist/sdk.js", headers: { "Access-Control-Allow-Origin": "*" } }));
  await page.route("**/demo/*/*", async route => {
    const [, , slug, file] = new URL(route.request().url()).pathname.split("/");
    const source = JSON.parse(await readFile(`dist/starters/${slug}.json`, "utf8"));
    return route.fulfill({
      body: Buffer.from(source["web/" + file], "base64"),
      contentType: { html: "text/html", css: "text/css", js: "text/javascript" }[file.split(".").pop()],
      headers: { "Access-Control-Allow-Origin": "*", "Content-Security-Policy": "sandbox allow-scripts" },
    });
  });
  await before?.(page);
  await page.goto("/");
  const shot = async name => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (!process.env.CONTROL_SCREENSHOTS) return;
    await mkdir(process.env.CONTROL_SCREENSHOTS, { recursive: true, mode: 0o700 });
    await page.screenshot({ path: join(process.env.CONTROL_SCREENSHOTS, `home-${size}-${name}.png`) });
  };
  const stage = name => page.locator(`.stage[data-demo=${name}]`);
  return {
    page, shot, stage,
    title: page.getByRole("heading", { name: "Une brique. Mille outils." }),
    scene: page.locator("[data-scene]"),
    link: name => page.getByRole("link", { name, exact: true }),
    // Brings an app forward and waits until the visitor can use it.
    async open(name) {
      await stage(name).locator(".pane").evaluate(pane => pane.scrollIntoView({ block: "center" }));
      await expect(stage(name)).toHaveAttribute("data-full", "true");
      return page.frameLocator(`.stage[data-demo=${name}] iframe`);
    },
  };
}

async function useEveryApp({ open, shot }) {
  const leave = await open("conges");
  // The next month always has free working days in view.
  await leave.getByRole("button", { name: "Mois suivant" }).click();
  await leave.locator("[data-day][aria-pressed=false]").nth(8).click();
  await expect(leave.getByRole("status")).toHaveText("1 jour pour vous ce mois-ci");
  await shot("conges");
  const lunch = await open("dejeuner");
  await expect(lunch.getByRole("status")).toContainText("Chez Nadia est en tête.");
  await lunch.getByRole("button", { name: /^La crêperie/ }).click();
  await expect(lunch.getByRole("button", { name: /^La crêperie/ })).toContainText("Tom, Vous");
  await lunch.getByLabel("Une autre adresse").fill("Chez Momo");
  await lunch.getByRole("button", { name: "Proposer" }).click();
  await expect(lunch.getByText("Proposé par vous")).toBeVisible();
  await shot("dejeuner");
  const stock = await open("stock");
  await expect(stock.getByRole("status")).toHaveText("2 pièces à commander");
  for (const count of ["2", "1"]) {
    await stock.getByRole("button", { name: "Prendre une pièce : Huile de chaîne" }).click();
    await expect(stock.getByRole("listitem").filter({ hasText: "Huile de chaîne" }).locator(".step b")).toHaveText(count);
  }
  await expect(stock.getByRole("status")).toHaveText("3 pièces à commander");
  await shot("stock");
}

for (const size of ["desktop", "phone"]) {
  test("an open installation introduces itself on " + size, async t => {
    const visitor = await visit(t, { size });
    const { page, shot, title, scene, stage, link } = visitor;
    await expect(title).toBeVisible();
    await expect(page).toHaveTitle(/^Milk · /);
    await expect(scene).toHaveAttribute("data-scene", "ready", { timeout: 30000 });
    await expect(stage("conges").getByText("Fais-nous un planning des congés.")).toBeVisible();
    await shot("top");
    await useEveryApp(visitor);

    // The carton turns with the mouse, a finger or the keyboard.
    const carton = stage("stock").getByRole("button", { name: "Tourner la brique de lait" });
    const before = await carton.screenshot();
    await carton.press("Enter");
    await expect.poll(async () => before.equals(await carton.screenshot())).toBe(false);

    await page.getByRole("heading", { name: "Votre application en trois étapes." }).scrollIntoViewIfNeeded();
    await expect(page.getByText("npm install -g")).toContainText(new URL(page.url()).origin + "/downloads/milk-cli.tgz");
    await expect(page.getByText(/claude mcp add/i)).toHaveCount(0);
    await page.locator("figure img").scrollIntoViewIfNeeded();
    await expect.poll(() => page.locator("figure img").evaluate(image => image.complete && image.naturalWidth)).toBe(1888);
    await shot("begin");

    const data = page.locator("#services details").filter({ hasText: "Données et stockage" });
    await expect(data.locator("dl")).toBeHidden();
    await data.locator("summary").press("Enter");
    await expect(data.locator("dl")).toBeVisible();
    await expect(data.locator("dt")).toHaveCount(3);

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

test("the first app and dashboard are usable while Three is still loading", async t => {
  let resume;
  const paused = new Promise(resolve => { resume = resolve; });
  const { page, open, scene, shot } = await visit(t, {
    before: async page => {
      // A late first intersection used to replace the already connected
      // calendar's port, leaving its next request waiting for a timeout.
      await page.addInitScript(() => {
        const Existing = window.IntersectionObserver;
        window.IntersectionObserver = class extends Existing {
          constructor(callback, options) {
            super((entries, observer) => {
              if (entries.some(e => e.target.matches(".stage[data-demo=conges]"))) {
                window.showCalendar = () => callback(entries, observer);
              } else callback(entries, observer);
            }, options);
          }
        };
      });
      await page.route("**/assets/scene-*.js", async route => { await paused; await route.continue(); });
    },
  });
  const calendar = await open("conges");
  await expect(calendar.getByRole("button", { name: "Mois suivant" })).toBeVisible();
  await expect(calendar.getByRole("status")).toHaveText("Cliquez sur vos jours d’absence.");
  await page.waitForFunction(() => typeof window.showCalendar === "function");
  await page.evaluate(() => window.showCalendar());
  await calendar.getByRole("button", { name: "Mois suivant" }).click();
  await expect(calendar.locator("[data-day]").first()).toBeEnabled();
  await expect(scene).toHaveAttribute("data-scene", "loading");
  await page.getByRole("button", { name: "Essayer la démo" }).click();
  const app = page.frameLocator(".dashboard-demo iframe");
  await expect(app.locator("#connection")).toHaveText("Données d’exemple");
  await expect(page.getByRole("link", { name: "Utiliser ce modèle" })).toHaveAttribute("href", "/register?modele=comptoir");
  await shot("dashboard");
  await app.getByRole("button", { name: "Nouvelle vente" }).click();
  await app.getByLabel("Libellé").fill("Première vente");
  await app.getByLabel("Montant").fill("81.56");
  await app.getByRole("button", { name: "Enregistrer" }).click();
  await expect(app.locator("#rows")).toContainText("Première vente");
  await expect(app.locator('#metrics [data-metric="total"] strong')).toContainText("81,56");
  await page.getByRole("button", { name: "Fermer la démonstration" }).click();
  await expect(page.getByRole("button", { name: "Essayer la démo" })).toBeFocused();
  await page.getByRole("button", { name: "Essayer la démo" }).click();
  await expect(app.locator("#connection")).toHaveText("Données d’exemple");
  await expect(app.locator("#rows")).not.toContainText("Première vente");
  await page.getByRole("button", { name: "Fermer la démonstration" }).click();
  resume();
  await expect(scene).toHaveAttribute("data-scene", "ready", { timeout: 30000 });
  await page.getByRole("button", { name: "Animer la brique" }).click();
  await expect(page.locator(".stage[data-demo=conges]")).toHaveAttribute("data-full", "true");
  await expect(calendar.getByRole("button", { name: "Mois suivant" })).toBeVisible();
});

test("a fast scroll still opens the app it lands on", async t => {
  const { page, scene, stage } = await visit(t, { size: "phone" });
  await expect(scene).toHaveAttribute("data-scene", "ready", { timeout: 30000 });
  await stage("stock").locator(".note").evaluate(note => note.scrollIntoView({ block: "end" }));
  await expect(stage("stock")).toHaveAttribute("data-full", "true");
  await expect(page.frameLocator(".stage[data-demo=stock] iframe").getByRole("status")).toHaveText("2 pièces à commander");
});

test("reduced motion shows the apps at once in a still scene", async t => {
  const { page, scene, open } = await visit(t, { reducedMotion: "reduce" });
  await expect(scene).toHaveAttribute("data-scene", "ready", { timeout: 30000 });
  await open("conges");
  await page.waitForTimeout(800);
  const first = await page.screenshot();
  await page.waitForTimeout(400);
  assert.ok(first.equals(await page.screenshot()));
});

test("the apps stay usable when the graphics context is lost", async t => {
  const visitor = await visit(t);
  await visitor.open("conges");
  await expect(visitor.scene).toHaveAttribute("data-scene", "ready", { timeout: 30000 });
  await visitor.page.evaluate(() => document.querySelector(".set canvas:last-child").getContext("webgl2").getExtension("WEBGL_lose_context").loseContext());
  await expect(visitor.scene).toHaveAttribute("data-scene", "flat");
  await useEveryApp(visitor);
});

const withoutScene = {
  "WebGL is unavailable": page => page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; }),
  "the graphics context is lost at once": page => page.addInitScript(() => {
    const { getContext } = HTMLCanvasElement.prototype;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      const context = getContext.call(this, type, ...rest);
      if (type === "webgl2") setTimeout(() => context.getExtension("WEBGL_lose_context").loseContext());
      return context;
    };
  }),
  "the scene fails to load": page => page.route("**/assets/scene-*.js", route => route.abort()),
};
for (const [reason, before] of Object.entries(withoutScene)) {
  test("the page stays complete when " + reason, async t => {
    const visitor = await visit(t, { before });
    await expect(visitor.scene).toHaveAttribute("data-scene", "flat");
    await expect(visitor.title).toBeVisible();
    await expect(visitor.link("Créer mon organisation").first()).toBeVisible();
    await useEveryApp(visitor);
    await visitor.shot("flat-" + reason.split(" ").at(-1));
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

test("the poster loads one layout, mobile navigation and example selection work without the renderer", async t => {
  const layouts = [];
  const { page, link, scene } = await visit(t, { size: "phone", reducedMotion: "reduce",
    before: async page => {
      page.on("request", r => { if (r.url().includes("/prairie-")) layouts.push(r.url()); });
      await page.route("**/assets/scene-*.js", route => route.abort());
    } });
  await expect(scene).toHaveAttribute("data-scene", "flat");
  assert.equal(layouts.length, 1);
  assert.match(layouts[0], /prairie-mobile-/);
  const menu = page.getByRole("button", { name: "Ouvrir le menu" });
  await menu.click();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.click();
  await link("Exemples").click();
  await expect(page).toHaveURL(/#exemples$/);
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  const nav = page.getByRole("navigation", { name: "Choisir une application" });
  const button = name => nav.getByRole("button", { name });
  await button("Stock").click();
  await expect(button("Stock")).toHaveAttribute("aria-pressed", "true");
  const stock = page.frameLocator(".stage[data-demo=stock] iframe");
  await stock.getByRole("button", { name: "Prendre une pièce : Huile de chaîne" }).click();
  await button("Congés").click();
  await expect(button("Congés")).toHaveAttribute("aria-pressed", "true");
  await button("Stock").press("Enter");
  await expect(button("Stock")).toHaveAttribute("aria-pressed", "true");
  await expect(stock.getByRole("listitem").filter({ hasText: "Huile de chaîne" }).locator(".step b")).toHaveText("2");
  await expect(link("Créer mon inventaire")).toBeVisible();
  await link("Créer mon inventaire").click();
  await expect(page).toHaveURL(/register\?modele=stock$/);
  await expect(page.getByLabel("Nom de l’organisation")).toBeVisible();
});
