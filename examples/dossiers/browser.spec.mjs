import { test, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";

// The app's portable test exercises the form in a scripts-only frame. Milk's
// end-to-end suite also tests the real SDK, preview, documents and database.
for (const width of [320, 390, 1280]) {
  test("Folio / " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const patches = [];
    await page.exposeFunction("saveRecord", patch => {
      patches.push(patch);
      return patches.length === 1 ? { error: { code: "OFFLINE" } } : { data: { id: "created" }, error: null };
    });
    function fixture() {
      window.milk = { from: () => ({
        describe: async () => ({ visibility: "personal", columns: {
          titre: "text", client: "text", statut: "text", budget: "number", notes: "text",
          piece: "json", confidentiel: "boolean", options: "json",
        } }),
        insert: patch => ({ select: () => ({ single: () => window.saveRecord(patch) }) }),
      }) };
    }
    await page.route("**/*", route => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== "http://localhost") return route.abort();
      if (pathname === "/sdk.js") return route.fulfill({ contentType: "text/javascript", body: "(" + fixture + ")()" });
      const headers = pathname === "/index.html" ? { "Content-Security-Policy": "sandbox allow-scripts" }
        : { "Access-Control-Allow-Origin": "null" };
      return route.fulfill({ headers, path: fileURLToPath(new URL("./web" + pathname, import.meta.url)) });
    });
    await page.goto("http://localhost/index.html");
    const button = name => page.getByRole("button", { name, exact: true });
    await button("Nouveau dossier").click();
    await button("Enregistrer").click();
    expect(patches).toHaveLength(0);
    await page.locator('[name="titre"]').fill("Mosaïque");
    await page.getByLabel("Budget (€)").fill("0");
    await page.getByLabel("Confidentiel").selectOption("false");
    await page.getByLabel("Options").fill("{");
    await button("Enregistrer").click();
    expect(patches).toHaveLength(0);
    await page.getByLabel("Options").fill('{"format":"A5"}');
    await button("← Tous les dossiers").click();
    await button("Continuer la saisie").click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await button("Enregistrer").click();
    await expect(page.locator("#result")).toContainText("non confirmé");
    expect(patches[0]).toEqual({ titre: "Mosaïque", budget: 0, confidentiel: false, statut: "À lancer", options: { format: "A5" } });
    await button("Enregistrer").click();
    await expect(page.locator("#saved")).toHaveText("Dossier enregistré.");
  });
}
