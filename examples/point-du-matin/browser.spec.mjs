import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Browser fixture only. No server, authentication or database policy is exercised.
for (const width of [390, 1280]) {
  test.describe("point-du-matin / " + width, () => {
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
        await mkdir("/tmp/screens", { recursive: true });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        await page.screenshot({
          path: "/tmp/screens/" + name + "-" + width + ".png",
          fullPage: true,
        });
      };
      const find = (selector) => page.locator(selector);
      const click = (selector) => (width === 390 ? find(selector).tap() : find(selector).click());
      let notes = [];
      let mode = "offline";
      let fail = false;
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
      await page.exposeFunction("query", (action, value, id) => {
        if (fail) return { error: { message: "fixture error" } };
        if (action === "insert") notes.push({ ...value, id: crypto.randomUUID() });
        if (action === "update")
          Object.assign(
            notes.find((row) => row.id === id),
            value,
          );
        if (action === "delete") notes = notes.filter((row) => row.id !== id);
        return { data: notes, error: null };
      });
      await page.goto("http://localhost/index.html");
      await expect(find("#notice")).toContainText("indisponible");
      await expect(find("li")).toHaveCount(0);
      await shot("disconnected");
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
      await click("#save");
      await expect(find("li button")).toHaveText("Voir ma note");
      expect(notes.some((note) => note.tender === "crispy:abc")).toBe(true);
      await click("li button");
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
