import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The example runs without any remote provider. Live writes are exercised by
// the platform test with the real Milk player, SDK and PostgreSQL.
function fixture() {
  const empty = { data: [], error: null };
  window.milk = {
    auth: { getUser: async () => ({ name: "Camille" }) },
    from: () => ({
      aggregate: async () => empty,
      subscribe: refresh => { void refresh(); return () => {}; },
      select() { return this; }, order() { return this; }, eq() { return this; },
      range: async () => empty,
    }),
  };
}

for (const width of [320, 390, 1280]) {
  test("Comptoir · " + width, async ({ browser }) => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, locale: "fr-FR", hasTouch: width < 500 });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== "http://localhost") return route.abort();
      if (url.pathname === "/sdk.js") return route.fulfill({
        contentType: "text/javascript", body: "(" + fixture.toString() + ")()",
      });
      return route.fulfill({
        headers: url.pathname === "/index.html" ? { "Content-Security-Policy": "sandbox allow-scripts" }
          : { "Access-Control-Allow-Origin": "*" },
        path: fileURLToPath(new URL("./web" + url.pathname, import.meta.url)),
      });
    });
    const find = id => page.locator("#" + id);
    const shot = async name => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      if (!process.env.PILOT_SCREENSHOTS) return;
      await mkdir(process.env.PILOT_SCREENSHOTS, { recursive: true, mode: 0o700 });
      await page.screenshot({ path: join(process.env.PILOT_SCREENSHOTS, "comptoir-" + name + "-" + width + ".png"), fullPage: true });
    };
    await page.goto("http://localhost/index.html");
    await expect(find("connection")).toHaveText("Données d’exemple");
    await expect(page.locator(".record")).toHaveCount(5);
    await shot("home");
    const slider = page.getByRole("slider");
    await slider.press("Home");
    await expect(slider).toHaveAttribute("aria-valuenow", "1");
    await slider.press("ArrowRight");
    await expect(slider).toHaveAttribute("aria-valuenow", "2");
    const focus = (await slider.getAttribute("aria-valuetext")).split(" · ")[0];
    await expect(find("drill")).toContainText(focus);
    await find("drill").click();
    await expect(find("date")).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
    const dates = await page.locator(".record .date").allTextContents();
    expect(dates.length).toBeGreaterThan(0);
    expect(dates.every(date => date.startsWith(focus))).toBe(true);
    await shot("day");
    await find("reset").click();
    await expect(find("date")).toHaveValue("");
    await page.getByText("Vue d’ensemble").click();
    await find("report").click();
    await expect(find("delivery")).toContainText("Exemple en lecture seule");
    await expect(find("send")).toBeHidden();
    await expect(find("report-bars").locator("div")).toHaveCount(4);
    await expect(find("report-text")).toContainText("Meilleure journée");
    await shot("report");
    await find("done").click();
    await page.getByRole("button", { name: /^Panier moyen/ }).click();
    await page.getByText("30 jours").click();
    await expect(slider).toHaveAttribute("aria-valuemax", "30");
    await find("more").click();
    await expect(page.locator(".record")).toHaveCount(12);
    await find("next").click();
    await expect(find("page")).toHaveText("Page 2");
    await find("channel").selectOption("Marchés");
    await expect(page.locator(".channel").first()).toHaveText("Marchés");
    await shot("journal");
    await page.getByText("Relevés", { exact: true }).click();
    await expect(find("subtitle")).toHaveText("Cumuls enregistrés");
    await find("new").click();
    await expect(page.getByLabel("Libellé")).toBeFocused();
    await shot("dialog");
    await page.keyboard.press("Escape");
    await find("switch").click();
    await expect(find("rows")).toContainText("Aucun relevé");
    await page.getByText("Vue d’ensemble").click();
    await expect(find("rows")).toContainText("Créez une vente");
    await expect(find("metrics")).toContainText("0,00");
    expect(errors).toEqual([]);
    await page.close();
  });
}
