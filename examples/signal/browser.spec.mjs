import { test, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Browser fixture only. No server, authentication or database policy is exercised.
for (const width of [390, 1280]) {
  test.describe("signal / " + width, () => {
    test.use({ hasTouch: width === 390, viewport: { width, height: 850 } });
    test("fixture", async ({ page }) => {
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== "http://localhost") {
          errors.push(url.origin);
          return route.abort();
        }
        if (url.pathname === "/sdk.js")
          return route.fulfill({
            contentType: "text/javascript",
            body: "(" + fixture.toString() + ")()",
          });
        // Scripts-only sandbox like an opaque app frame. Only fixture modules need CORS.
        const headers =
          url.pathname === "/index.html"
            ? { "Content-Security-Policy": "sandbox allow-scripts" }
            : url.pathname.endsWith(".js")
              ? { "Access-Control-Allow-Origin": "null" }
              : {};
        return route.fulfill({
          headers,
          path: fileURLToPath(new URL("./web" + url.pathname, import.meta.url)),
        });
      });
      const shot = async (name) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        const directory = process.env.PILOT_SCREENSHOTS;
        if (!directory) return;
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const image = await page.screenshot({ fullPage: true });
        await writeFile(join(directory, name + "-" + width + ".png"), image, {
          flag: "wx",
          mode: 0o600,
        });
      };
      const find = (selector) => page.locator(selector);
      const click = (selector) => (width === 390 ? find(selector).tap() : find(selector).click());
      const observations = [];
      let fail = false;
      await page.exposeFunction("query", (value) => {
        if (fail) return { error: { message: "fixture error" } };
        if (value) observations.push(value);
        return { data: observations, error: null };
      });
      await page.goto("http://localhost/index.html");
      await expect(find("li")).toContainText("Aucune observation");
      await expect(find("tbody tr")).toHaveCount(24);
      const selectedRowVisible = () =>
        page.evaluate(() => {
          const last = document
            .querySelector('tbody button[aria-current="true"]')
            .closest("tr")
            .getBoundingClientRect();
          return (
            last.top >= document.querySelector("thead th").getBoundingClientRect().bottom - 1 &&
            last.bottom <= document.querySelector(".scroll").getBoundingClientRect().bottom + 1
          );
        });
      expect(await selectedRowVisible()).toBe(true);
      await shot("signal");
      expect(await selectedRowVisible()).toBe(true);
      for (const hours of [12, 48, 24]) {
        await click('[data-hours="' + hours + '"]');
        await expect(find("tbody tr")).toHaveCount(hours);
        await expect(find("#chart rect")).toHaveCount(hours);
      }
      if (width === 390) await find("#chart").tap({ position: { x: 36, y: 95 } });
      else await find("#chart").click({ position: { x: 36, y: 95 } });
      await expect(find("#height")).toHaveText("1,74");
      expect(await selectedRowVisible()).toBe(true);
      await find("#chart").press("ArrowRight");
      await expect(find("#height")).toHaveText("1,53");
      await find("#body").fill("Vagues longues");
      await click("tbody tr:last-child button");
      await expect(find("#body")).toHaveValue("");
      await click("tbody tr:nth-last-child(2) button");
      await expect(find("#body")).toHaveValue("Vagues longues");
      fail = true;
      await click("#save");
      await expect(find("#status")).toContainText("non confirmé");
      await click("#retry");
      await expect(find("#status")).toContainText("indisponible");
      fail = false;
      await click("#retry");
      await click("#save");
      await expect(find("li")).toHaveText("Vagues longues");
      await page.reload();
      await expect(find("tbody tr:nth-last-child(2) td:last-child")).toHaveText("1");
      await click("tbody tr:nth-last-child(2) button");
      await expect(find("li")).toHaveText("Vagues longues");
      expect(observations).toEqual([
        { measured_at: "2026-05-12T01:00:00.000Z", body: "Vagues longues" },
      ]);
      expect(errors).toEqual([]);
    });
  });
}
function fixture() {
  window.milk = {
    from(name) {
      if (name !== "observations") throw Error("table");
      return { select: () => window.query(), insert: (value) => window.query(value) };
    },
  };
}
