import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { installation, random } from "./installation.mjs";

test("Studio and personal settings follow operator restarts and revocation", async t => {
  const { origin, bootstrap, restart } = await installation(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: origin, locale: "fr-FR" });
  page.setDefaultTimeout(5000);
  const button = name => page.getByRole("button", { name, exact: true });
  async function post(path, data) {
    const response = await page.request.post("/api/" + path, { headers: { origin }, data });
    assert.equal(response.status(), 200, path);
  }
  const manifest = {
    app: "brief", frontend: "web",
    connections: { veille: { connector: "crispy@1", identity: "viewer", allow: ["crispy_find_tenders"] } },
  };
  async function studio(label) {
    await page.goto("/studio/brief");
    await expect(page.getByText("veille · " + label)).toBeVisible();
    await page.getByRole("link", { name: "Mes connexions" }).click();
    await expect(page.getByRole("heading", { name: "Crispy" })).toBeVisible();
  }
  async function capture(name) {
    const dir = process.env.STUDIO_SCREENSHOTS;
    for (const width of [1360, 390]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (dir) {
        await mkdir(dir, { recursive: true });
        await page.screenshot({ path: join(dir, name + "-" + width + ".png"), fullPage: true });
      }
    }
  }

  // Suppress Playwright diagnostics for fields and requests containing synthetic secrets.
  try {
    await post("join", { name: "Lou", email: "lou@example.test", password: random(), token: bootstrap });
  } catch {
    assert.fail("Owner registration failed");
  }
  await post("deploy", {
    manifest, source: { "milk.yaml": Buffer.from(JSON.stringify(manifest)).toString("base64") },
    assets: { "index.html": "YQ==" },
  });
  await studio("Désactivé");
  await expect(page.getByText("Désactivé", { exact: true })).toBeVisible();
  await expect(button("Connecter")).toHaveCount(0);
  await expect(button("Révoquer")).toHaveCount(0);
  await capture("disabled");

  await restart({ crispy: "original" });
  await studio("À connecter");
  await button("Connecter").click();
  try {
    await page.getByLabel("Jeton personnel").fill(random());
  } catch {
    assert.fail("Token field unavailable");
  }
  await button("Confirmer la connexion").click();
  await expect(button("Remplacer")).toBeVisible();
  await studio("Connecté");
  await expect(page.getByText("Jeton enregistré", { exact: true })).toBeVisible();
  await capture("saved");

  await restart({ crispy: "moved" });
  await studio("À connecter");
  await expect(page.getByText(/jeton enregistré est inutilisable/)).toBeVisible();
  await expect(button("Remplacer")).toBeVisible();
  await expect(button("Révoquer")).toBeVisible();
  await capture("moved");
  await restart({ crispy: "original" });
  await studio("Connecté");

  await restart();
  await studio("Désactivé");
  await expect(button("Remplacer")).toHaveCount(0);
  await expect(button("Connecter")).toHaveCount(0);
  await expect(button("Révoquer")).toBeVisible();
  await capture("inactive");
  await button("Révoquer").click();
  await page.getByRole("dialog").getByRole("button", { name: "Révoquer" }).click();
  await expect(page.getByText("Connexion révoquée.")).toBeVisible();
  await expect(button("Révoquer")).toHaveCount(0);
  await restart({ crispy: "original" });
  await studio("À connecter");
  await expect(button("Connecter")).toBeVisible();
});
