import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Browser fixture only. No server, authentication or database policy is exercised.
for (const width of [280, 390, 1280]) {
  test("conges / " + width, async ({ browser }) => {
    const context = await browser.newContext({ locale: "fr-FR", hasTouch: width < 1280, viewport: { width, height: 850 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const tables = { absences: [] };
    let actor = "Alice";
    let fail = false;
    let slow = 0;
    let calls = 0;
    const settled = async () => {
      for (let before = -1; before !== calls; await page.waitForTimeout(80)) before = calls;
    };
    const writes = [];
    await page.exposeFunction("actor", () => actor);
    await page.exposeFunction("query", async (table, action, value, filters) => {
      calls += 1;
      if (action !== "select") writes.push(action);
      if (action === "delete") await new Promise((resolve) => setTimeout(resolve, slow));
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
      return { data: action === "insert" ? [] : rows, error: null };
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
    const day = (name) => page.getByRole("button", { name: new RegExp("^" + name + "( mai)?(,|$)") });
    await expect(page.locator("#month")).toHaveText("mai 2027");
    await expect(status).toHaveText("Cliquez sur vos jours d’absence.");
    // Weekends and public holidays are not for sale.
    await expect(page.getByText("Ascension")).toBeVisible();
    await expect(day("jeudi 6")).toHaveCount(0);
    await expect(day("samedi 8")).toHaveCount(0);
    await press(day("mardi 18"));
    await expect(day("mardi 18")).toHaveAttribute("aria-pressed", "true");
    await expect(status).toHaveText("1 jour pour vous ce mois-ci");
    await day("mercredi 19").press("Enter");
    await expect(day("mercredi 19")).toBeFocused();
    await expect(page.locator(".bar")).toHaveCount(1);
    await expect.poll(() => tables.absences.map((row) => row.day)).toEqual(["2027-05-18", "2027-05-19"]);
    if (width === 1280) {
      // One stroke of the mouse takes several days, and gives them back.
      const from = await day("lundi 24").boundingBox();
      const to = await day("vendredi 28").boundingBox();
      for (const count of [7, 2]) {
        await page.mouse.move(from.x + 20, from.y + 12);
        await page.mouse.down();
        await page.mouse.move(to.x + 20, to.y + 12, { steps: 2 });
        await page.mouse.up();
        await expect.poll(() => tables.absences.length).toBe(count);
      }
    }
    actor = "Basile";
    await page.reload();
    await press(day("mercredi 19"));
    await expect(day("mercredi 19")).toHaveAccessibleName(/absents : Alice/);
    await expect(page.locator(".bar")).toHaveText(["Vous", "Alice"]);
    await shot("conges");
    // Off, then on again before the first answer. The last click wins.
    slow = 150;
    writes.length = 0;
    await press(day("mercredi 19"));
    await press(day("mercredi 19"));
    await expect.poll(() => writes).toEqual(["delete", "insert"]);
    expect(tables.absences.filter((row) => row.user_id === "Basile")).toHaveLength(1);
    await expect(day("mercredi 19")).toHaveAttribute("aria-pressed", "true");
    // Colleagues' changes appear with the answer.
    tables.absences.push({ user_id: "Chloé", display_name: "Chloé", month: "2027-05", day: "2027-05-20" });
    await press(day("vendredi 14"));
    await expect(page.locator(".bar", { hasText: "Chloé" })).toHaveCount(1);
    await press(day("vendredi 14"));
    await expect.poll(() => tables.absences.filter((row) => row.user_id === "Basile").length).toBe(1);
    tables.absences = tables.absences.filter((row) => row.user_id !== "Chloé");
    await page.getByRole("button", { name: "Mois suivant" }).click();
    await expect(page.locator("#month")).toHaveText("juin 2027");
    await expect(page.locator(".bar")).toHaveCount(0);
    await page.getByRole("button", { name: "Mois précédent" }).click();
    await settled();
    fail = true;
    await press(day("vendredi 21"));
    await expect(status).toHaveText("Jours non enregistrés. Réessayez.");
    await page.reload();
    await expect(status).toHaveText("Calendrier indisponible.");
    await expect(day("mardi 18")).toBeDisabled();
    fail = false;
    await press(page.getByRole("button", { name: "Actualiser" }));
    await expect(day("mardi 18")).toBeEnabled();
    expect(tables.absences.filter((row) => row.user_id === "Basile")).toHaveLength(1);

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
