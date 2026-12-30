import { test, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Browser fixture only. No server, authentication or database policy is exercised.
for (const width of [320, 390, 1280]) {
  test.describe("signal / " + width, () => {
    const phone = width < 500;
    test.use({ hasTouch: phone, viewport: { width, height: 850 } });
    test("fixture", async ({ page }) => {
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const moduleGate = Promise.withResolvers();
      const dataGate = Promise.withResolvers();
      // Resolve the initial HTTP request before pausing module execution.
      // Firefox needs a loaded document for the optional loading screenshot.
      await page.exposeFunction("waitForModule", () => moduleGate.promise);
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== "http://localhost") {
          errors.push(url.origin);
          return route.abort();
        }
        if (url.pathname === "/app.js" && !url.search) {
          return route.fulfill({
            contentType: "text/javascript",
            headers: { "Access-Control-Allow-Origin": "null" },
            body: 'await window.waitForModule(); await import("./app.js?ready");',
          });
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
      const click = (selector) => (phone ? find(selector).tap() : find(selector).click());
      const observations = [];
      let failure;
      let writes = 0;
      await page.exposeFunction("query", async (query) => {
        await dataGate.promise;
        if (query.action === "insert") writes++;
        if (failure === query.action) return { data: null, error: { message: "fixture error" } };
        if (query.action === "insert") {
          const created_at = new Date(Date.UTC(2026, 4, 13, 0, observations.length)).toISOString();
          observations.push({ ...query.value, created_at });
          return { data: [observations.at(-1)], error: null };
        }
        if (query.action === "aggregate") {
          const counts = new Map();
          for (const { measured_at } of observations) {
            if (measured_at < query.from || measured_at >= query.to) continue;
            counts.set(measured_at, (counts.get(measured_at) ?? 0) + 1);
          }
          return { data: Array.from(counts, ([group, total]) => ({ group, total })), error: null };
        }
        const data = observations.filter((row) => row.measured_at === query.time)
          .reverse().slice(query.from, query.to + 1);
        return { data, error: null };
      });
      // The SDK can be ready long before the deferred module runs.
      const requested = page.waitForRequest("**/app.js");
      await page.goto("http://localhost/index.html", { waitUntil: "commit" });
      await requested;
      await page.waitForFunction(() => Boolean(window.milk));
      await expect(find("nav button:disabled")).toHaveCount(3);
      await expect(find("#interval")).toContainText("Chargement");
      await expect(find("#interval")).toBeInViewport();
      await expect(find(".monitor")).toHaveAttribute("inert", "");
      await expect(find(".reading")).toBeHidden();
      await expect(find("#body")).toBeDisabled();
      await expect(find("#save")).toBeDisabled();
      await find("#chart").focus();
      await expect(find("#chart")).not.toBeFocused();
      await shot("signal-loading");
      moduleGate.resolve();
      await expect(find("#status")).toHaveText("Lecture du journal…");
      await expect(find("#body")).toBeDisabled();
      await expect(find("#save")).toBeDisabled();
      await expect(find(".reading")).toBeVisible();
      await click('[data-hours="12"]');
      await expect(find("tbody tr")).toHaveCount(12);
      await find("#chart").press("Home");
      await expect(find("#chart")).toHaveAttribute("aria-valuenow", "1");
      await find("#chart").press("End");
      await click('[data-hours="24"]');
      dataGate.resolve();
      await expect(find("#body")).toBeEnabled();
      await expect(find("#save")).toBeEnabled();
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
      if (phone) await find("#chart").tap({ position: { x: 36, y: 95 } });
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
      failure = "insert";
      await click("#save");
      await expect(find("#status")).toContainText("non confirmé");
      failure = "aggregate";
      await click("#retry");
      await expect(find("#status")).toContainText("indisponible");
      await expect(find("#body")).toBeDisabled();
      await expect(find("#save")).toBeDisabled();
      await expect(find("#body")).toHaveValue("Vagues longues");
      failure = undefined;
      await click("#retry");
      await expect(find("#save")).toBeEnabled();
      failure = "select";
      await click("#save");
      await expect(find("#status")).toContainText("enregistrée");
      await expect(find("#status")).toContainText("indisponible");
      await expect(find("#status")).toContainText("Inutile de ressaisir");
      await expect(find("#body")).toHaveValue("");
      await expect(find("#save")).toBeDisabled();
      await expect(find("li")).toHaveCount(0);
      await expect(find("tbody tr:nth-last-child(2) td:last-child")).toHaveText("—");
      await shot("signal-saved-offline");
      await click("#retry");
      await expect(find("#status")).toContainText("indisponible");
      await expect(find("#status")).toContainText("enregistrée");
      failure = undefined;
      await click("#retry");
      await expect(find("li")).toHaveText("Vagues longues");
      await expect(find("#body")).toHaveValue("");
      expect(writes).toBe(2); // One rejected write, one confirmed. Retries only read.
      expect(observations).toEqual([
        { measured_at: "2026-05-12T01:00:00.000Z", body: "Vagues longues", created_at: "2026-05-13T00:00:00.000Z" },
      ]);
      for (let i = 1; i <= 1001; i++) {
        observations.push({
          measured_at: "2026-05-12T23:00:00.000Z",
          created_at: new Date(Date.UTC(2026, 4, 13, 0, i)).toISOString(),
          body: "Observation " + i,
        });
      }
      await page.reload();
      await expect(find("tbody tr:first-child td:last-child")).toHaveText("1001");
      await expect(find("tbody tr:nth-last-child(2) td:last-child")).toHaveText("1");
      await expect(find("li")).toHaveCount(10);
      await expect(find("li:first-child")).toHaveText("Observation 1001");
      await expect(find("li:first-child")).toHaveAttribute("title", /13 mai 2026.*16:41 UTC/);
      await expect(find("#page")).toHaveText("1 / 101");
      await shot("signal-history");
      await click("#older");
      await expect(find("li:first-child")).toHaveText("Observation 991");
      await click("#last");
      await expect(find("#page")).toHaveText("101 / 101");
      await expect(find("li")).toHaveText("Observation 1");
      await expect(find("#older")).toBeDisabled();
      await click("#newer");
      await expect(find("li:first-child")).toHaveText("Observation 11");
      await click("#first");
      await expect(find("li:first-child")).toHaveText("Observation 1001");
      await click("tbody tr:nth-last-child(2) button");
      await expect(find("li")).toHaveText("Vagues longues");
      await expect(find("#pages")).toBeHidden();
      await expect(find("#body")).toHaveValue("");
      // Return the previous hour's failure only after the new hour has loaded.
      await page.evaluate(() => {
        const query = window.query;
        window.delayed = Promise.withResolvers();
        window.query = (input) => input.action === "select" && input.time === "2026-05-12T01:00:00.000Z"
          ? window.delayed.promise : query(input);
      });
      await click("#refresh");
      await expect(find("#status")).toContainText("Lecture du journal");
      await click("tbody tr:first-child button");
      await expect(find("li:first-child")).toHaveText("Observation 1001");
      await page.evaluate(() => {
        window.delayed.resolve({ data: null, error: { message: "late failure" } });
        return new Promise(requestAnimationFrame);
      });
      await expect(find("#retry")).toBeHidden();
      await expect(find("li:first-child")).toHaveText("Observation 1001");
      expect(writes).toBe(2);
      expect(errors).toEqual([]);
    });
  });
}
function fixture() {
  window.milk = {
    from(name) {
      if (name !== "observations") throw Error("table");
      return {
        insert: (value) => window.query({ action: "insert", value }),
        aggregate(metrics, { groupBy, window: period }) {
          if (metrics.total !== "count" || groupBy !== "measured_at" || period.column !== groupBy)
            throw Error("counts");
          return window.query({ action: "aggregate", from: period.from, to: period.to });
        },
        select(columns) {
          if (columns !== "body,created_at") throw Error("projection");
          let time;
          let sorted = false;
          return {
            eq(field, value) {
              if (field !== "measured_at") throw Error("filter");
              time = value;
              return this;
            },
            order(column, { ascending }) {
              sorted = column === "created_at" && ascending === false;
              return this;
            },
            range(from, to) {
              if (!time || !sorted || to - from !== 9 || from < 0) throw Error("page");
              return window.query({ action: "select", time, from, to });
            },
          };
        },
      };
    },
  };
}
