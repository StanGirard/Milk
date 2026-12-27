import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Browser fixture only. No server, authentication or database policy is exercised.
for (const width of [280, 390, 1280]) {
  test("stock / " + width, async ({ browser }) => {
    const context = await browser.newContext({ locale: "fr-FR", hasTouch: width < 1280, viewport: { width, height: 850 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const tables = { items: [], movements: [] };
    let actor = "Alice";
    let fail = false;
    let calls = 0;
    const settled = async () => {
      for (let before = -1; before !== calls; await page.waitForTimeout(80)) before = calls;
    };
    await page.exposeFunction("actor", () => actor);
    await page.exposeFunction("query", (table, action, value, filters) => {
      calls += 1;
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
    await page.goto("http://localhost/index.html");
    await expect(status).toHaveText("Aucune pièce pour le moment.");
    await press(page.getByRole("button", { name: "Ajouter une pièce" }));
    await expect(page.getByLabel("Nom")).toBeFocused();
    await page.getByLabel("Nom").fill("Patins de frein");
    await page.getByLabel("Rangement").fill("Bac A3");
    await page.getByLabel("Minimum").fill("3");
    await press(page.getByRole("button", { name: "Enregistrer" }));
    await expect(status).toHaveText("1 pièce à commander");
    const row = page.getByRole("listitem");
    await expect(row).toContainText("Bac A3 · commander 3");
    const less = page.getByRole("button", { name: "Prendre une pièce : Patins de frein" });
    const more = page.getByRole("button", { name: "Ranger une pièce : Patins de frein" });
    await expect(less).toBeDisabled();
    for (let count = 1; count <= 4; count++) {
      await more.press("Enter");
      await expect(more).toBeFocused();
      await expect(row.locator(".step b")).toHaveText(String(count));
    }
    await expect(status).toHaveText("Rien à commander");
    await expect(row.locator(".units i")).toHaveCount(4);
    await expect.poll(() => tables.movements.length).toBe(4);
    expect(tables.items[0].quantity).toBe(4);
    actor = "Basile";
    await page.reload();
    await expect(page.locator("#last")).toContainText("Alice a rangé 1 × patins de frein");
    await press(less);
    await press(less);
    await expect(row.locator(".gap")).toHaveCount(1);
    await expect(page.locator("#last")).toContainText("Vous avez pris 1 × patins de frein, à l’instant");
    await expect.poll(() => tables.movements.length).toBe(6);
    await shot("stock");
    await settled();
    // Alice puts five back while Basile still sees two. Both changes count.
    tables.items[0].quantity += 5;
    await press(less);
    await expect(row.locator(".step b")).toHaveText("6");
    expect(tables.items[0].quantity).toBe(6);
    await settled();
    // Everything is gone before Basile reaches the shelf.
    tables.items[0].quantity = 0;
    await less.press("Enter");
    await expect(status).toHaveText("Il n’en reste plus.");
    await expect(row.locator(".step b")).toHaveText("0");
    await expect(more).toBeFocused();
    expect(tables.items[0].quantity).toBe(0);
    tables.items[0].quantity = 2;
    await page.reload();
    await expect(row.locator(".step b")).toHaveText("2");
    // Quick clicks all count.
    for (const step of [more, more, more, less]) await step.click({ delay: 20 });
    await expect.poll(() => tables.items[0].quantity).toBe(4);
    await press(less);
    await press(less);
    await expect.poll(() => tables.items[0].quantity).toBe(2);
    fail = true;
    await press(more);
    await expect(status).toHaveText("Mouvement non enregistré. Réessayez.");
    fail = false;
    await press(page.getByRole("button", { name: "Actualiser" }));
    await expect(row.locator(".step b")).toHaveText("2");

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
