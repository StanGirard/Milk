import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { installation, random } from "../composition/installation.mjs";

async function resources(page) {
  return page.evaluate(() => performance.getEntriesByType("resource")
    .filter(r => r.name.includes("/assets/") && /\.js$/.test(r.name))
    .map(r => ({
      name: new URL(r.name).pathname.split("/").at(-1).split("-")[0],
      bytes: r.encodedBodySize,
      cached: !r.transferSize,
    })));
}

function summarize(t, page, entries) {
  const size = entries.filter(r => !r.cached).reduce((sum, item) => sum + item.bytes, 0);
  t.diagnostic(page + " · " + size + " transferred JS bytes · " + entries.map(r => r.name).join(" "));
  return size;
}

test("a cold sign-in and library only load their own scripts and reuse immutable bundles", async t => {
  const { origin, bootstrap } = await installation(t, { signup: true });
  const dir = process.env.PRODUCT_CAPTURES;
  const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost", "--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const open = (options = {}) => browser.newPage({ baseURL: origin, locale: "fr-FR", colorScheme: "light", ...options });
  const login = await open();
  await login.goto("/login");
  await expect(login.getByRole("heading", { name: "Se connecter" })).toBeVisible();
  const first = await resources(login);
  assert.ok(first.some(r => r.name === "auth"));
  assert.ok(!first.some(r => ["shelf", "scene", "Studio", "home", "workspace"].includes(r.name)));
  const authBytes = summarize(t, "Sign-in", first);
  assert.ok(authBytes > 0 && authBytes < 95 * 1024);
  await login.close();

  const page = await open({ viewport: { width: 1180, height: 620 }, deviceScaleFactor: 1.6 });
  const blocked = [];
  await page.exposeFunction("recordBlockedResource", directive => blocked.push(directive));
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation", event => {
    void window.recordBlockedResource(event.effectiveDirective + " " + event.blockedURI);
  }));
  const api = async (path, data, method = "POST") => {
    const response = await page.request.fetch(origin + "/api/" + path, { method, data, headers: { origin }, maxRedirects: 0 });
    assert.equal(response.status(), 200, path);
  };
  await api("join", { token: bootstrap, name: "Camille Petit", email: "camille@example.org", password: random() });
  await api("organizations/default", { name: "Les Alpages" }, "PATCH");
  for (const template of ["conges", "dejeuner", "stock"]) await api("starters", { template, slug: template });
  // Measure a returning owner outside the 15-minute release preview window.
  // release-preview.browser.ts covers the just-deployed, single-frame path.
  await page.addInitScript(() => {
    const now = Date.now;
    Date.now = () => now() + 60 * 60_000;
  });
  await page.goto("/");
  const cards = page.locator("article.card");
  await expect(cards).toHaveCount(3);
  await expect(page.locator(".card iframe")).toHaveCount(0);
  const library = await resources(page);
  assert.ok(library.some(r => r.name === "shelf"));
  assert.ok(!library.some(r => ["scene", "home", "Studio", "Data", "Services", "Jobs", "Player", "workspace", "starter"].includes(r.name)));
  const bytes = summarize(t, "Library", library);
  assert.ok(bytes > 0 && bytes < 102 * 1024);

  if (dir) {
    await mkdir(dir, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(dir, "portal.png"), animations: "disabled" });
    const home = await open({ viewport: { width: 1200, height: 630 } });
    await home.goto("/");
    await expect(home.locator("[data-scene]")).toHaveAttribute("data-scene", "ready", { timeout: 30000 });
    await expect(home.getByRole("heading", { name: "Une brique. Mille outils." })).toBeVisible();
    await home.evaluate(async () => { await document.fonts.ready; await document.querySelector(".print-hero img").decode(); });
    await home.screenshot({ path: join(dir, "preview.jpg"), type: "jpeg", quality: 92, animations: "disabled",
      style: ".home .down { visibility:hidden }" });
    await home.close();
  }

  await page.reload();
  await expect(cards).toHaveCount(3);
  const warm = await resources(page);
  assert.ok(warm.some(r => r.name === "shelf" && r.cached));
  assert.equal(summarize(t, "Library (warm)", warm), 0);

  // The player can reuse its scripts while the server checks the current
  // session and issues a new frame for every visit.
  const frames = [];
  page.on("response", r => {
    if (r.url().endsWith("/api/apps/conges/frame")) frames.push(r.status());
  });
  await page.goto("/apps/conges");
  await expect(page.frameLocator("iframe").locator("body")).toBeVisible();
  await page.reload();
  await expect(page.frameLocator("iframe").locator("body")).toBeVisible();
  const player = await resources(page);
  assert.ok(player.some(r => r.name === "Player" && r.cached));
  assert.equal(summarize(t, "Player (warm)", player), 0);
  assert.deepEqual(frames, [200, 200]);

  await page.goto("/studio/conges");
  await expect(page.getByRole("button", { name: "Services", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Services", exact: true }).click();
  await expect(page.getByText("E-mails avec Resend", { exact: true })).toBeVisible();
  assert.deepEqual(blocked, []);
});
