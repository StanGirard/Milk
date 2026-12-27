import { test, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Browser fixture only. No server, authentication or database policy is exercised.
for (const width of [390, 1280]) {
  test.describe("pistes / " + width, () => {
    test.use({ hasTouch: width === 390, viewport: { width, height: 850 } });
    test("fixture", async ({ page }) => {
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const moduleGate = Promise.withResolvers();
      const dataGate = Promise.withResolvers();
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== "http://localhost") {
          errors.push(url.origin);
          return route.abort();
        }
        if (url.pathname === "/app.js") await moduleGate.promise;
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
      const votes = [];
      let actor = "Alice";
      let fail = false;
      await page.exposeFunction("actor", () => actor);
      await page.exposeFunction("query", async (action, value, id, owner) => {
        await dataGate.promise;
        if (fail) return { error: { message: "fixture error" } };
        if (action === "insert") votes.push({ ...value, id: String(votes.length), user_id: actor });
        if (action === "update")
          Object.assign(
            votes.find((row) => row.id === id && row.user_id === owner && owner === actor),
            value,
          );
        return { data: votes, error: null };
      });
      // The SDK can be ready long before the deferred module runs.
      const requested = page.waitForRequest("**/app.js");
      await page.goto("http://localhost/index.html", { waitUntil: "commit" });
      await requested;
      await page.waitForFunction(() => Boolean(window.milk));
      await expect(find("#compare")).toBeDisabled();
      await expect(find("#status")).toContainText("Chargement");
      await expect(find("#status")).toBeInViewport();
      await shot("pistes-loading");
      moduleGate.resolve();
      await expect(find("#status")).toContainText("Lecture des votes");
      await expect(find("article button:disabled")).toHaveCount(3);
      await expect(find("#compare")).toBeEnabled();
      if (width === 390) await click("#compare");
      else await find("#compare").press("Enter");
      await expect(find("dialog select")).toHaveCount(2);
      await click("#close");
      await expect(find("article button:disabled")).toHaveCount(3);
      dataGate.resolve();
      await page.waitForLoadState("load");
      await expect(find("#status")).toContainText("Aucun vote");
      expect(
        await find("article img").evaluateAll((images) =>
          images.every((image) => image.naturalWidth > 0),
        ),
      ).toBe(true);
      await shot("pistes");
      for (const button of await find(".expand").all()) {
        await button.click();
        await expect(find("dialog img")).toBeVisible();
        await page.keyboard.press("Escape");
      }
      await click("#compare");
      await find("select").last().selectOption("2");
      await expect(find("dialog img").last()).toHaveAttribute("src", "./phase.svg");
      await find("select").first().selectOption("2");
      await expect(find("dialog img").last()).toHaveAttribute("src", "./resonances.svg");
      await shot("compare");
      await click("#close");
      const choices = find("article [aria-pressed]");
      await choices.first().click();
      await expect(find("tbody")).toContainText("Alice (vous)");
      actor = "Basile";
      await page.reload();
      await choices.last().click();
      await expect(find("tbody tr")).toHaveCount(2);
      await choices.nth(1).click();
      await expect(find("tbody tr").last()).toContainText("Floraison");
      await page.reload();
      await expect(choices.nth(1)).toHaveAttribute("aria-pressed", "true");
      expect(votes.map((v) => v.choice)).toEqual(["resonances", "bloom"]);
      fail = true;
      await choices.first().click();
      await expect(find("#status")).toContainText("non confirmé");
      await click("#retry");
      await expect(find("#status")).toContainText("indisponibles");
      await expect(find("article button:disabled")).toHaveCount(3);
      await expect(find("#compare")).toBeEnabled();
      fail = false;
      await click("#retry");
      await expect(find("#status")).toHaveText("2 votes");
      await expect(choices.first()).toBeEnabled();
      expect(errors).toEqual([]);
    });
  });
}
function fixture() {
  window.milk = {
    auth: {
      getUser: async () => {
        const name = await window.actor();
        return { name, id: name };
      },
    },
    from(name) {
      if (name !== "votes") throw Error("table");
      return {
        select: () => window.query("select"),
        insert: (value) => window.query("insert", value),
        update: (value) => ({
          eq: (column, id) => ({
            eq: (key, owner) => {
              if (column !== "id" || key !== "user_id") throw Error("filters");
              return window.query("update", value, id, owner);
            },
          }),
        }),
      };
    },
  };
}
