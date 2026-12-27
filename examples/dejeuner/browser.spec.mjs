import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Browser fixture only. No server, authentication or database policy is exercised.
for (const width of [280, 390, 1280]) {
  test("dejeuner / " + width, async ({ browser }) => {
    const context = await browser.newContext({ locale: "fr-FR", hasTouch: width < 1280, viewport: { width, height: 850 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const tables = { places: [], votes: [] };
    let actor = "Alice";
    let fail = false;
    let held;
    let reads = 0;
    await page.exposeFunction("actor", () => actor);
    await page.exposeFunction("query", async (table, action, value, filters) => {
      if (fail) return { data: null, error: { message: "fixture error" } };
      const rows = tables[table].filter((row) => filters.every(([key, expected]) => row[key] === expected));
      if (action === "insert") {
        for (const values of [value].flat()) {
          const created_at = new Date(1e12 + tables[table].length).toISOString();
          tables[table].push({ id: table + tables[table].length, user_id: actor, created_at, ...values });
        }
      }
      if (action === "update") for (const row of rows) Object.assign(row, value);
      if (action === "delete") tables[table] = tables[table].filter((row) => !rows.includes(row));
      const data = action === "insert" ? [] : rows.map((row) => ({ ...row }));
      if (action === "select" && held) {
        reads += 1;
        await held;
      }
      return { data, error: null };
    });
    await page.route("**/*", (route) => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== "http://localhost") return errors.push(origin), route.abort();
      if (pathname === "/sdk.js") {
        return route.fulfill({ contentType: "text/javascript", body: "(" + fixture.toString() + ")()" });
      }
      // Scripts-only sandbox like an opaque app frame. Only fixture modules need CORS.
      const headers = pathname === "/index.html" ? { "Content-Security-Policy": "sandbox allow-scripts" }
        : { "Access-Control-Allow-Origin": "null" };
      return route.fulfill({ headers, path: fileURLToPath(new URL("./web" + pathname, import.meta.url)) });
    });
    const shot = async (name) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const directory = process.env.PILOT_SCREENSHOTS;
      if (!directory) return;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await page.screenshot({ fullPage: true, path: join(directory, name + "-" + width + ".png") });
    };
    const press = (locator) => (width < 1280 ? locator.tap() : locator.click());
    const status = page.getByRole("status");
    await page.clock.setFixedTime(new Date(2027, 4, 12, 10));
    await page.goto("http://localhost/index.html");
    await expect(status).toHaveText("Le 13 mai. Proposez la première adresse.");
    const input = page.getByLabel("Une autre adresse");
    const place = (name) => page.getByRole("button", { name: new RegExp("^" + name) });
    await input.fill("Chez Nadia");
    await input.press("Enter");
    await expect(place("Chez Nadia")).toContainText("Proposé par Alice");
    await expect(input).toHaveValue("");
    await input.fill("La crêperie du port");
    await press(page.getByRole("button", { name: "Proposer" }));
    await expect(page.locator("li")).toHaveCount(2);
    await press(place("Chez Nadia"));
    await expect(status).toHaveText("Le 13 mai. Chez Nadia est en tête.");
    await expect(place("Chez Nadia")).toHaveAttribute("aria-pressed", "true");
    actor = "Basile";
    await page.reload();
    await press(place("La crêperie"));
    await expect(status).toHaveText("Le 13 mai. Égalité.");
    await press(place("Chez Nadia"));
    await expect(place("Chez Nadia")).toContainText("Alice, Vous");
    await shot("dejeuner");
    await press(place("Chez Nadia"));
    await expect(place("Chez Nadia")).toContainText("1");
    expect(tables.votes.map(({ user_id, week }) => [user_id, week])).toEqual([["Alice", "2027-05-13"]]);
    // Alice voted from two devices. Only the latest vote counts, and it moves whole.
    const twice = { user_id: "Alice", display_name: "Alice", week: "2027-05-13", place: tables.places[1].id };
    tables.votes.push({ id: "twice", created_at: new Date(2e12).toISOString(), ...twice });
    actor = "Alice";
    await page.reload();
    await expect(status).toHaveText("Le 13 mai. La crêperie du port est en tête.");
    await expect(place("Chez Nadia")).toContainText("0");
    await place("Chez Nadia").press("Enter");
    await expect(status).toHaveText("Le 13 mai. Chez Nadia est en tête.");
    await expect(place("Chez Nadia")).toBeFocused();
    await expect(place("Chez Nadia")).toContainText("1");
    // A slow refresh never brings back the votes from before a click, and never
    // announces the next week before its votes are there.
    const refresh = async () => {
      const answer = Promise.withResolvers();
      reads = 0;
      held = answer.promise;
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect.poll(() => reads).toBe(2);
      held = undefined;
      return answer.resolve;
    };
    let release = await refresh();
    await press(place("La crêperie"));
    await expect(status).toHaveText("Le 13 mai. La crêperie du port est en tête.");
    release();
    await page.waitForTimeout(100);
    await expect(place("La crêperie")).toHaveAttribute("aria-pressed", "true");
    // Coming back to the tab before a vote shows does not cut it short.
    const answer = Promise.withResolvers();
    reads = 0;
    held = answer.promise;
    await place("Chez Nadia").press("Enter");
    await expect.poll(() => reads).toBe(2);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    held = undefined;
    answer.resolve();
    await expect(status).toHaveText("Le 13 mai. Chez Nadia est en tête.");
    await expect(place("Chez Nadia")).toBeFocused();
    expect(reads).toBe(2);
    actor = "Basile";
    // The next week starts without votes and keeps the places. A page left open
    // shows it before it takes a vote.
    await page.clock.setFixedTime(new Date(2027, 4, 14, 10));
    release = await refresh();
    await press(place("Chez Nadia"));
    await expect(status).toHaveText("Le 20 mai. Aucun vote.");
    release();
    expect(tables.votes.every(({ week }) => week === "2027-05-13")).toBe(true);
    await expect(page.locator("li")).toHaveCount(2);
    fail = true;
    await press(place("Chez Nadia"));
    await expect(status).toHaveText("Non enregistré. Réessayez.");
    fail = false;
    await press(page.getByRole("button", { name: "Actualiser" }));
    await expect(status).toHaveText("Le 20 mai. Aucun vote.");

    expect(errors).toEqual([]);
    await context.close();
  });
}
function fixture() {
  const chain = (table, action, value, filters = []) => ({
    eq: (key, expected) => chain(table, action, value, [...filters, [key, expected]]),
    then: (resolve, reject) => window.query(table, action, value, filters).then(resolve, reject),
  });
  window.milk = {
    auth: { getUser: async () => ({ id: await window.actor(), name: await window.actor(), email: "" }) },
    from: (table) => ({
      select: () => chain(table, "select"),
      insert: (value) => chain(table, "insert", value),
      update: (value) => chain(table, "update", value),
      delete: () => chain(table, "delete"),
    }),
  };
}
