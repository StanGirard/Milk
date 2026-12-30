import { test, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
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
    let failReads = false;
    let loseReceipt = false;
    let calls = 0;
    const error = { data: null, error: { code: "TIMEOUT", message: "fixture error" } };
    const inserted = (table, values) => {
      const created_at = new Date(Date.now() + tables[table].length).toISOString();
      const row = { id: table + tables[table].length, user_id: actor, created_at, ...values };
      tables[table].push(row);
      return row;
    };
    const settled = async () => {
      for (let before = -1; before !== calls; await page.waitForTimeout(80)) before = calls;
    };
    await page.exposeFunction("actor", () => actor);
    await page.exposeFunction("query", (table, action, value, filters, order, range) => {
      calls += 1;
      if (fail || (failReads && action === "select")) return error;
      let rows = tables[table].filter((row) => filters.every(([key, expected]) => row[key] === expected));
      if (action === "select") {
        if (order) rows.sort((a, b) => a[order.key].localeCompare(b[order.key]) * (order.ascending ? 1 : -1));
        if (range) rows = rows.slice(range[0], range[1] + 1);
        if (rows.length > 1000) return { data: null, error: { code: "TOO_MANY_ROWS" } };
      }
      if (action === "insert") {
        expect(table).toBe("items");
        rows = [inserted(table, value)];
      }
      if (action === "increment") {
        const { id, column, by, min, max, append } = value;
        const item = tables.items.find(item => item.id === id);
        expect([table, column, min]).toEqual(["items", "quantity", 0]);
        expect(append).toMatchObject({ table: "movements", values: { item: id, change: by, display_name: actor } });
        if (!item || item.quantity + by < min || item.quantity + by > max) return { data: [], error: null };
        item.quantity += by;
        inserted(append.table, append.values);
        rows = [item];
        if (loseReceipt) return error;
      }
      return { data: rows, error: null };
    });
    await serve(page, errors);
    const shot = async (name) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const directory = process.env.PILOT_SCREENSHOTS;
      if (!directory) return;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(join(directory, name + "-" + width + ".png"), await page.screenshot({ fullPage: true }), { flag: "wx" });
    };
    const press = (locator) => (width < 1280 ? locator.tap() : locator.click());
    const status = page.getByRole("status");
    await page.goto("http://localhost/index.html");
    await expect(status).toHaveText("Aucune pièce pour le moment.");
    await press(page.getByRole("button", { name: "Ajouter une pièce" }));
    await expect(page.getByLabel("Nom")).toBeFocused();
    await page.getByLabel("Nom").fill("Patins de frein");
    await page.getByLabel("Rangement").fill("Bac A3");
    const initial = page.getByLabel("Quantité de départ");
    const minimum = page.getByLabel("Minimum", { exact: true });
    const save = page.getByRole("button", { name: "Enregistrer" });
    await minimum.fill("10");
    for (const value of ["", "-1", "1.5"]) {
      await initial.fill(value);
      await press(save);
      await expect(initial).toBeFocused();
      expect(tables.items).toHaveLength(0);
    }
    await initial.fill("7");
    await shot("stock-ajout");
    failReads = true;
    await press(save);
    await expect(status).toHaveText("Pièce enregistrée. Actualisation impossible.");
    failReads = false;
    const refresh = page.getByRole("button", { name: "Actualiser" });
    await press(refresh);
    await expect(refresh).toBeHidden();
    expect(tables.items).toHaveLength(1);
    const row = page.locator("#items > li");
    const less = page.getByRole("button", { name: "Prendre une pièce : Patins de frein" });
    const more = page.getByRole("button", { name: "Ranger une pièce : Patins de frein" });
    await expect(row.locator(".step b")).toHaveText("7");
    await expect(row).toContainText("Bac A3 · 3 à commander");
    expect(tables.movements).toHaveLength(0);
    await expect(page.locator("#history")).toBeHidden();
    actor = "Basile";
    await page.reload();
    await press(less);
    await expect.poll(() => tables.movements.length).toBe(1);
    actor = "Alice";
    await page.reload();
    await expect(row.locator(".step b")).toHaveText("6");
    await expect(row).toContainText("Bac A3 · 4 à commander");
    await expect(row.locator(".gap")).toHaveCount(4);
    await expect(page.locator("#last")).toContainText("Basile a pris 1 × patins de frein");
    await press(page.locator("#history summary"));
    await expect(page.locator("#heading")).toHaveText("1 mouvement aujourd’hui");
    await expect(page.locator("#movements li")).toHaveCount(1);
    await expect(page.locator("#movements li")).toContainText("Sortie · 1 × patins de frein · Basile à");
    expect(tables.movements).toMatchObject([{ item: tables.items[0].id, user_id: "Basile", change: -1 }]);
    await shot("stock-sortie");

    // Both effects of a confirmed adjustment survive a failed refresh.
    failReads = true;
    await press(less);
    await expect(status).toHaveText("Mouvement enregistré. Actualisation impossible.");
    await expect(row.locator(".step b")).toHaveText("5");
    await expect(page.locator("#movements li")).toHaveCount(2);
    failReads = false;
    await press(refresh);
    await expect(refresh).toBeHidden();
    expect(tables.movements).toHaveLength(2);

    // A committed write with a lost reply must never be replayed.
    loseReceipt = true;
    await press(less);
    await expect(status).toContainText("Mouvement non confirmé.");
    await expect(less).toBeDisabled();
    loseReceipt = false;
    await press(refresh);
    await expect(less).toBeEnabled();
    await expect(row.locator(".step b")).toHaveText("4");
    expect(tables.movements).toHaveLength(3);

    // Leave the initial value at zero for the original keyboard flow.
    tables.items.length = tables.movements.length = 0;
    await page.reload();
    await press(page.getByRole("button", { name: "Ajouter une pièce" }));
    await page.getByLabel("Nom").fill("Patins de frein");
    await page.getByLabel("Rangement").fill("Bac A3");
    await minimum.fill("3");
    await press(save);
    await expect(status).toHaveText("1 référence à commander");
    await expect(row).toContainText("Bac A3 · 3 à commander");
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
    await expect(status).toContainText("Mouvement non confirmé.");
    fail = false;
    await press(refresh);
    await expect(refresh).toBeHidden();
    await expect(row.locator(".step b")).toHaveText("2");

    const existing = tables.movements.length;
    await page.evaluate(() => {
      const { from } = window.milk;
      window.milk.from = table => ({ ...from(table), increment: undefined });
    });
    await press(less);
    await expect(status).toContainText("Cette version de Milk");
    expect(tables.movements).toHaveLength(existing);
    expect(tables.items[0].quantity).toBe(2);

    if (width === 390) {
      const day = tables.movements.at(-1).day;
      for (let i = 1; i <= 1000; i++) {
        const item = inserted("items", { name: "Pièce " + i, minimum: 1, quantity: 1 });
        inserted("movements", { item: item.id, day, change: 1, display_name: actor });
      }
      await page.reload();
      await expect(row).toHaveCount(1001);
      await expect(page.locator("#last")).toContainText("1 × pièce 1000");
      await expect(page.locator("#movements li")).toHaveCount(20);
    }
    expect(errors).toEqual([]);
    await context.close();
  });
}

for (const [first, extra] of [["increment", false], ["increment", true], ["insert", false]]) {
  const pending = extra ? "a withdrawal and a new part" : first === "insert" ? "two withdrawals" : "another withdrawal";
  test("stock / a lost " + first + " reply cancels " + pending + " before the refresh returns", async ({ page }) => {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const reply = Promise.withResolvers();
    const refresh = Promise.withResolvers();
    const writes = [];
    const item = { id: "part", name: "Patins", quantity: 7, minimum: 10 };
    const tables = { items: [item], movements: [] };
    let rereading = false;
    await page.exposeFunction("actor", () => "Basile");
    await page.exposeFunction("query", async (table, action, values) => {
      if (action === "select") {
        if (writes.length) {
          rereading = true;
          await refresh.promise;
        }
        return { data: tables[table], error: null };
      }
      writes.push(action);
      if (action === "increment") {
        item.quantity += values.by;
        tables.movements.unshift({ ...values.append.values, user_id: "Basile", created_at: new Date().toISOString() });
      } else tables.items.push({ id: "other", ...values });
      if (writes.length === 1) {
        await reply.promise;
        return { data: null, error: { code: "TIMEOUT", message: "lost reply" } };
      }
      return { data: [item], error: null };
    });
    await serve(page, errors);
    await page.goto("http://localhost/index.html");
    const less = page.getByRole("button", { name: "Prendre une pièce : Patins" });
    const more = page.getByRole("button", { name: "Ranger une pièce : Patins" });
    const count = page.locator("#items .step b").first();
    const status = page.getByRole("status");
    const open = page.getByRole("button", { name: "Ajouter une pièce" });
    const save = page.getByRole("button", { name: "Enregistrer" });
    await open.click();
    await page.getByLabel("Nom").fill("Chaîne");
    if (first === "insert") await save.click();
    await less.click();
    await less.click();
    if (extra) await save.click();
    await expect(count).toHaveText("5");
    await expect.poll(() => writes).toEqual([first]);
    reply.resolve();
    await expect.poll(() => rereading).toBe(true);
    await expect(status).toContainText(first === "increment" ? "Mouvement non confirmé." : "Ajout non confirmé.");
    await expect(status).toContainText(first === "increment" && !extra
      ? "Le geste en attente reste à refaire" : "2 gestes en attente restent à refaire");
    await expect(count).toHaveText("7");
    for (const button of [less, more, open, save]) await expect(button).toBeDisabled();
    // Even a late event delivered to a disabled control must be ignored.
    await less.dispatchEvent("click");
    await save.dispatchEvent("click");
    await expect(count).toHaveText("7");
    expect(writes).toEqual([first]);
    refresh.resolve();
    await expect(page.locator("#items > li")).toHaveCount(first === "increment" ? 1 : 2);
    await expect(count).toHaveText(first === "increment" ? "6" : "7");
    await expect(less).toBeDisabled();
    await page.getByRole("button", { name: "Actualiser" }).click();
    await expect(less).toBeEnabled();
    await expect(save).toBeEnabled();
    await expect(count).toHaveText(first === "increment" ? "6" : "7");
    expect(writes).toEqual([first]);
    await less.click();
    await expect(count).toHaveText(first === "increment" ? "5" : "6");
    await expect.poll(() => writes).toEqual([first, "increment"]);
    expect(errors).toEqual([]);
  });
}

function serve(page, errors) {
  return page.route("**/*", (route) => {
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
}

function fixture() {
  const chain = (table, action, value, filters = [], order, range) => ({
    eq: (key, expected) => chain(table, action, value, [...filters, [key, expected]], order, range),
    order: (key, { ascending = true } = {}) => chain(table, action, value, filters, { key, ascending }, range),
    range: (first, last) => chain(table, action, value, filters, order, [first, last]),
    select: () => chain(table, action, value, filters, order, range),
    then: (resolve, reject) => window.query(table, action, value, filters, order, range).then(resolve, reject),
  });
  window.milk = {
    auth: { getUser: async () => ({ id: await window.actor(), name: await window.actor(), email: "" }) },
    from: (table) => ({
      select: () => chain(table, "select"),
      insert: (value) => chain(table, "insert", value),
      increment: (column, by, options) => chain(table, "increment", { ...options, column, by }),
    }),
  };
}
