import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

function fixture(mode) {
  window.refreshes = 0;
  window.data = [];
  window.milk = {
    services: { status: async () => ({ environment: mode }) },
    from: table => {
      if (table !== "releves" || mode !== "production") throw new Error("Unexpected table");
      return {
        select() { return this; }, order() { return this; }, eq() { return this; },
        range: async () => ({ data: window.data, error: null }),
        subscribe(refresh, fail) {
          window.refresh = refresh;
          window.fail = fail;
          void refresh();
          return () => { window.refreshes++; };
        },
      };
    },
  };
}

async function open(browser, width, mode, slack = false) {
  const page = await browser.newPage({ viewport: { width, height: 980 }, locale: "fr-FR", hasTouch: width < 500 });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://localhost") return route.abort();
    const headers = url.pathname === "/index.html" ? { "Content-Security-Policy": "sandbox allow-scripts" }
      : { "Access-Control-Allow-Origin": "*" };
    if (url.pathname === "/sdk.js") return route.fulfill({
      contentType: "text/javascript", headers, body: "(" + fixture.toString() + ")(" + JSON.stringify(mode) + ")",
    });
    if (url.pathname === "/delivery.js" && slack) return route.fulfill({
      headers, contentType: "text/javascript", body:
        'export const slack = { action: "notify", send: async () => { window.sent = (window.sent || 0) + 1; throw new Error("connection"); } };',
    });
    return route.fulfill({ headers, path: fileURLToPath(new URL("./web" + url.pathname, import.meta.url)) });
  });
  const shot = async name => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    if (!process.env.PILOT_SCREENSHOTS) return;
    await mkdir(process.env.PILOT_SCREENSHOTS, { recursive: true, mode: 0o700 });
    await page.screenshot({ path: join(process.env.PILOT_SCREENSHOTS, "tresorerie-" + name + "-" + width + ".png"), fullPage: true });
  };
  await page.goto("http://localhost/index.html");
  return { page, errors, shot };
}

for (const width of [320, 390, 768, 1280]) {
  test("Trésorerie · aperçu à " + width, async ({ browser }) => {
    const { page, errors, shot } = await open(browser, width, "preview");
    await expect(page.locator("#amount")).toHaveText("48 217,50 €");
    await expect(page.locator("#preview")).toBeVisible();
    await expect(page.locator("#chart .curve")).toHaveCount(1);
    await expect(page.locator("#rows li")).toHaveCount(5);
    await shot("overview");
    await page.getByText("7 j", { exact: true }).click();
    await expect(page.locator("#chart .dot:visible")).toHaveCount(7);
    await page.locator("#explore").press("ArrowLeft");
    await expect(page.locator("#cursor")).toHaveText(/46.784,25/);
    await page.locator("#older").click();
    await expect(page.locator("#position")).toHaveText("6 – 10 sur 90");
    await page.locator("#newer").click();
    await page.getByText("90 j", { exact: true }).click();
    await page.locator("#prepare").click();
    await expect(page.locator("#message")).toHaveValue(/Exemple fictif/);
    await expect(page.locator("#send")).toBeHidden();
    await page.locator("#copy").click();
    await expect(page.locator("#feedback")).toHaveText(/copié|sélectionné/);
    await shot("review");
    await page.locator("#close").click();
    expect(errors).toEqual([]);
    await page.close();
  });
}

test("No live sample, old balance preserved, new readings supersede a prepared report and uncertain sends never auto-retry", async ({ browser }) => {
  const { page, errors, shot } = await open(browser, 1200, "production", true);
  await expect(page.locator("#empty")).toBeVisible();
  await expect(page.locator("#amount")).toHaveText("—");
  await expect(page.locator("#prepare")).toBeDisabled();
  await expect(page.locator("#preview")).toBeHidden();
  await shot("empty");
  async function add(id, days, centimes) {
    await page.evaluate(async ({ id, days, centimes }) => {
      window.data.unshift({ id, devise: "eur", created_at: new Date(Date.now() - days * 86400000).toISOString(), centimes });
      await window.refresh();
    }, { id, days, centimes });
  }
  await add("old", 4, -320);
  await expect(page.locator("#status")).toContainText("manquant");
  await page.locator("#prepare").click();
  await expect(page.locator("#send")).toBeDisabled();
  await add("current", 0, 0);
  await expect(page.locator("#feedback")).toContainText("changé");
  await expect(page.locator("#copy")).toBeDisabled();
  await page.locator("#close").click();
  await expect(page.locator("#amount")).toHaveText("0,00 €");
  await expect(page.locator("#day")).toHaveText("Indisponible");
  await expect(page.locator("#chart .curve")).toHaveCount(0);
  await page.evaluate(() => window.fail(new Error("offline")));
  await expect(page.locator("#notice")).toBeVisible();
  await expect(page.locator("#amount")).toHaveText("0,00 €");
  await page.locator("#retry").click();
  await expect(page.locator("#notice")).toBeHidden();
  await page.locator("#prepare").click();
  await page.locator("#send").click();
  await expect(page.locator("#feedback")).toContainText("Résultat incertain");
  await page.locator("#close").click();
  await page.locator("#prepare").click();
  await expect(page.locator("#send")).toBeDisabled();
  expect(await page.evaluate(() => window.sent)).toBe(1);
  expect(errors).toEqual([]);
  await page.close();
});
