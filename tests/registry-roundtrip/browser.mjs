import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright";

const sorted = ["Jardin partagé", "École de musique", "Médiathèque", "Réseau cyclable"];

export async function verifyBrowser(origin, url, credentials, shots) {
  const browser = await chromium.launch();
  let step;
  try {
    for (const [device, width, height] of [["desktop", 1366, 900], ["mobile", 390, 844]]) {
      step = device + " login";
      const page = await browser.newPage({
        viewport: { width, height }, isMobile: device === "mobile", hasTouch: device === "mobile",
        serviceWorkers: "block",
      });
      page.setDefaultTimeout(10000);
      let failures = 0;
      page.on("pageerror", () => failures++);
      await page.route("**/*", route => {
        const request = new URL(route.request().url());
        if (request.origin !== origin || request.pathname.startsWith("/r/")) {
          failures++;
          return route.abort();
        }
        return route.continue();
      });
      await page.goto(origin + "/login");
      await page.locator('[name="email"]').fill(credentials.email);
      await page.locator('[name="password"]').fill(credentials.password);
      await page.locator("form button.primary").click();
      await page.waitForURL(origin + "/");
      step = device + " portal";
      await page.goto(url);
      const nav = page.getByRole("navigation", { name: "Application" });
      await nav.getByRole("link", { name: "Milk" }).waitFor();
      await nav.getByRole("button", { name: "Options Milk" }).click();
      await nav.getByText("En ligne · v2", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await page.locator("iframe").getAttribute("sandbox"), "allow-scripts");
      const frame = page.frameLocator("iframe");
      await frame.getByRole("heading", { name: "Veille des marchés" }).waitFor();
      assert.equal(await frame.locator("html").evaluate(() => window.origin), "null");
      const button = name => frame.getByRole("button", { name }).click();
      async function check(view, titles, capture = false) {
        step = device + " " + view + " (" + titles.length + " rows)";
        const brief = view === "brief";
        await frame.getByRole("heading", { name: brief ? "Ma revue" : "File de travail" }).waitFor();
        const rows = frame.locator(brief ? "li strong" : "article strong");
        assert.deepEqual(await rows.allTextContents(), titles);
        for (const row of await rows.all()) assert.ok(await row.isVisible());
        if (!titles.length) {
          await frame.getByText(brief ? "Aucune échéance à venir." : "Aucun dossier").waitFor();
        }
        assert.ok(await frame.locator("html").evaluate(el => el.scrollWidth <= el.clientWidth));
        if (capture) await page.screenshot({ path: join(shots, device + "-" + view + ".png") });
      }

      await check("brief", sorted, true);
      await button("Tableau");
      await check("triage", sorted, true);
      await frame.getByRole("checkbox").check();
      await check("triage", sorted.slice(0, 2));
      await button("Revue");
      await check("brief", sorted.slice(0, 2));
      await frame.getByRole("combobox").selectOption("Ville du Lac");
      await check("brief", []);
      await button("Tableau");
      await check("triage", []);
      await frame.getByRole("checkbox").uncheck();
      await check("triage", sorted.slice(2));
      assert.equal(failures, 0, "page errors or blocked requests");
      await page.close();
    }
  } catch (error) {
    // Never print Playwright diagnostics containing login details or signed frame URLs.
    if (error instanceof assert.AssertionError) throw error;
    throw new Error("Browser journey failed at " + step);
  } finally {
    await browser.close();
  }
}
