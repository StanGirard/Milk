import { test, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Browser fixture only. No server, authentication or database policy is exercised.
for (const width of [390, 1280]) {
  test.describe("point-du-matin / " + width, () => {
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
      let notes = [];
      let mode = "offline";
      let fail = false;
      let insertFault = null;
      const actions = [];
      await page.exposeFunction("tenders", (days) => {
        expect(days).toBe(7);
        if (mode === "offline") throw Error("disconnected");
        if (mode === "empty") return [];
        return [
          {
            title: "École <test>",
            buyer: { name: "Commune" },
            deadline: new Date().toISOString(),
            opportunityId: "abc",
          },
          { deadline: "invalid" },
        ];
      });
      await page.exposeFunction("query", async (action, value, id) => {
        actions.push(action);
        await dataGate.promise;
        if (fail) return { error: { message: "fixture error" } };
        if (action === "insert") {
          notes.push({ ...value, id: crypto.randomUUID() });
          if (insertFault) {
            fail = insertFault === "lost reply and offline";
            insertFault = null;
            return { error: { message: "lost response after commit" } };
          }
        }
        if (action === "update")
          Object.assign(
            notes.find((row) => row.id === id),
            value,
          );
        if (action === "delete") notes = notes.filter((row) => row.id !== id);
        return { data: notes, error: null };
      });
      // The SDK can be ready long before the deferred module runs.
      const requested = page.waitForRequest("**/app.js");
      await page.goto("http://localhost/index.html", { waitUntil: "commit" });
      await requested;
      await page.waitForFunction(() => Boolean(window.milk));
      const disabledTools = find("main nav button:disabled, main .tools button:disabled");
      await expect(disabledTools).toHaveCount(6);
      await expect(find("#notice")).toContainText("Chargement");
      await expect(find("#notice")).toBeInViewport();
      await shot("point-loading");
      moduleGate.resolve();
      await expect(find("#notice")).toContainText("Lecture des dossiers");
      await expect.poll(() => actions).toEqual(["select"]);
      await expect(disabledTools).toHaveCount(6);
      dataGate.resolve();
      await expect(find("#notice")).toContainText("indisponible");
      await expect(find("li")).toHaveCount(0);
      await shot("disconnected");
      await expect(disabledTools).toHaveCount(0);
      await click("#source");
      await expect(find("li")).toHaveCount(6);
      await find("#source").press("Enter");
      await expect(find("#notice")).toContainText("Crispy indisponible");
      mode = "empty";
      await click("#refresh");
      await expect(find("#notice")).toContainText("Aucun marché");
      await click("#source");
      await expect(find("li")).toHaveCount(6);
      await shot("journal");
      await click("#urgent");
      await expect(find("li")).toHaveCount(3);
      await click("li:first-child button");
      await click("#close");
      await click("li:first-child button");
      await find("textarea").fill("Dossier privé");
      fail = true;
      await click("#save");
      await expect(find("#feedback")).toContainText("Échec");
      fail = false;
      await click("#save");
      await expect(find("li:first-child button")).toHaveText("Voir ma note");
      await click("#board");
      await expect(find("article")).toHaveCount(3);
      await click("article button >> nth=0");
      await expect(find("textarea")).toHaveValue("Dossier privé");
      await find("textarea").fill("Révisé");
      await click("#save");
      await expect(find("article")).toHaveCount(3);
      await click("#review");
      await expect(find("li")).toHaveCount(3);
      await click("#board");
      await click("#week");
      await expect(find("article")).toHaveCount(6);
      await shot("triage");
      mode = "online";
      await page.reload();
      await expect(find("li")).toContainText("École <test>");
      await click("li button");
      await expect(find("textarea")).toHaveValue("");
      await page.keyboard.press("Escape");
      await click("li button");
      await find("textarea").fill("Connecté");
      actions.length = 0;
      insertFault = "lost reply and offline";
      await click("#save");
      await expect(find("#feedback")).toContainText("Échec");
      await expect(find("textarea")).toHaveValue("Connecté");
      await click("#save");
      await expect(find("#save")).toBeEnabled();
      expect(actions.filter((action) => action === "insert")).toHaveLength(1);
      expect(actions.at(-1)).toBe("select");
      fail = false;
      await find("textarea").fill("Connecté et révisé");
      await click("#save");
      await expect(find("li button")).toHaveText("Voir ma note");
      expect(actions.filter((action) => action === "insert")).toHaveLength(1);
      expect(notes.filter((note) => note.tender === "crispy:abc")).toMatchObject([
        { body: "Connecté et révisé" },
      ]);
      expect(notes.some((note) => note.tender === "crispy:abc")).toBe(true);
      await click("li button");
      await click("#remove");
      await click("#remove");
      await expect(find("li button")).toHaveText("+ Note privée");

      // A successful reconciliation should confirm the save without a second write.
      await click("li button");
      await find("textarea").fill("Accusé perdu");
      actions.length = 0;
      insertFault = "lost reply";
      await click("#save");
      await expect(find("dialog")).not.toBeVisible();
      await expect(find("li button")).toHaveText("Voir ma note");
      expect(actions).toEqual(["insert", "select"]);
      await click("li button");
      await expect(find("textarea")).toHaveValue("Accusé perdu");
      await click("#remove");
      await click("#remove");
      await expect(find("li button")).toHaveText("+ Note privée");
      await click("#source");
      await click("li:first-child button");
      await expect(find("textarea")).toHaveValue("Révisé");
      await click("#remove");
      await click("#remove");
      await expect(find("li:first-child button")).toHaveText("+ Note privée");
      expect(notes).toHaveLength(0);
      fail = true;
      await click("#refresh");
      await expect(find("li:first-child button")).toBeDisabled();
      await expect(find("#notice")).toContainText("Carnet indisponible");
      expect(errors).toEqual([]);
    });
  });
}
function fixture() {
  window.milk = {
    connections: {
      crispy: {
        crispy_find_tenders: async (input) => ({
          tenders: await window.tenders(input.deadline_within_days),
        }),
      },
    },
    from(name) {
      if (name !== "notes") throw Error("table");
      const filter = (action, value) => ({
        eq: (key, id) => key === "id" && window.query(action, value, id),
      });
      return {
        select: () => window.query("select"),
        insert: (value) => window.query("insert", value),
        update: (value) => filter("update", value),
        delete: () => filter("delete"),
      };
    },
  };
}
