// Run after npm run build with node --import tsx --test tests/shelf/cover.browser.mjs
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { chromium, expect } from "@playwright/test";
import { project, publisher } from "../publisher/cover-fixture.mjs";

test("live posters, publication guide and Studio on the signed-in shelf", async t => {
  const server = serve({ hostname: "127.0.0.1", port: 0, fetch: request => app.fetch(request) });
  await once(server, "listening");
  t.after(() => server.close());
  const baseURL = "http://localhost:" + server.address().port;
  const { app, join } = await publisher(t, baseURL);
  app.get("/assets/*", serveStatic({ root: "./dist/web" }));
  app.get("/", serveStatic({ path: "./dist/web/index.html" }));
  app.get("/studio/:slug", serveStatic({ path: "./dist/web/index.html" }));

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL, locale: "fr-FR", hasTouch: true, permissions: ["clipboard-read", "clipboard-write"],
  });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const requests = [];
  page.on("request", req => {
    const { pathname } = new URL(req.url());
    if (pathname.includes("/cover/")) requests.push(pathname);
  });
  const post = async (path, data) => {
    const response = await page.request.post("/api/" + path, { data, headers: { Origin: baseURL } });
    expect(response.status()).toBe(200);
    return response.json();
  };
  await post("join", join("Camille Martin"));
  await page.goto("/");
  await expect(page.getByText("Votre première application")).toBeVisible();
  await expect(page.getByRole("button", { name: "Créer une app vierge" })).toBeVisible();
  await page.locator(".cli-guide > summary").click();
  await expect(page.locator(".guide a[href='/tokens']")).toBeVisible();

  // An intentionally wide, offline poster exercises cropping as well as real browser decoding.
  const webp = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 600;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#183b32";
    ctx.fillRect(0, 0, 1200, 600);
    ctx.translate(600, 300);
    for (let i = 0; i < 24; i++) {
      ctx.rotate(Math.PI / 12);
      ctx.fillStyle = i % 2 ? "#bedc85" : "#f5dfa5";
      ctx.beginPath();
      ctx.ellipse(0, 216, 24, 210, 0.35, 0, Math.PI * 2);
      ctx.fill();
    }
    return canvas.toDataURL("image/webp").split(",")[1];
  });
  const { revisionId } = await post("deploy", project("atelier", "Atelier", { "milk-cover.webp": webp }));
  for (const [slug, name] of [
    ["point-du-matin", "Point du matin"], ["pistes", "Pistes"], ["signal", "Signal"],
    ["revue", "Revue de projet"], ["suivi", "SuiviDesContributionsDeToutesLesÉquipes"],
  ]) await post("deploy", project(slug, name));
  const { apps } = await (await page.request.get("/api/apps")).json();
  const published = apps.find(a => a.slug === "atelier").updatedAt;
  const url = "/api/apps/atelier/cover/" + revisionId;
  const card = page.locator("article").filter({ hasText: "Atelier" });
  const shot = async name => {
    const overflow = await page.evaluate(() => {
      const items = document.querySelectorAll(".card, .byline, dialog, .guide, .copy");
      return [document.documentElement, ...items]
        .filter(el => el.scrollWidth > el.clientWidth)
        .map(el => [el.className, el.clientWidth, el.scrollWidth]);
    });
    expect(overflow).toEqual([]);
    const dir = process.env.SHELF_SCREENSHOTS;
    if (dir) {
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: resolve(dir, name + ".png"), animations: "disabled" });
    }
  };

  for (const width of [1360, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 740 : 920 });
    await page.goto("/");
    const poster = card.locator("img");
    await expect(poster).toHaveAttribute("src", url);
    await expect(poster).toHaveAttribute("alt", "");
    await expect(poster).toHaveCSS("object-fit", "cover");
    await poster.evaluate(image => image.decode());
    await expect(page.locator("svg.cover")).toHaveCount(5);
    await expect(card.locator(".byline")).toContainText("Camille Martin · v1");
    await expect(card.locator("time")).toHaveAttribute("datetime", published);
    await expect(card.locator("time")).toHaveAttribute("title", /Publiée le .*\d+:\d+:\d+/);
    await expect(card.locator("time")).toHaveText(
      "Publiée le " + new Date(published).toLocaleDateString("fr-FR", { dateStyle: "medium" }),
    );
    const studio = card.getByRole("link", { name: "Réglages de Atelier" });
    await expect(studio).toBeVisible();
    await expect(studio).toHaveText("Gérer");
    await expect(studio).toHaveCSS("white-space", "nowrap");
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveCSS("background-color",
        colorScheme === "light" ? "rgb(250, 249, 246)" : "rgb(23, 23, 22)");
      await shot(`shelf-${width}-${colorScheme}`);
    }
    const date = card.locator("time");
    await date.tap();
    await expect(date).toHaveText(await date.getAttribute("title"));
    await shot(`time-${width}`);
    await date.tap();
    await page.getByRole("button", { name: /^Créer/ }).click();
    await page.locator(".cli-guide > summary").click();
    await expect(page.locator(".guide a[href='/registry/']")).toBeVisible();
    await page.getByLabel("Copier la commande de création").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      `milk init mon-app --design --registry ${baseURL}\ncd mon-app`,
    );
    await page.getByLabel("Copier la commande de vérification").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("milk deploy --dry-run --json");
    await shot(`guide-${width}`);
    await page.keyboard.press("Escape");
    await studio.click();
    if (width === 320) {
      await expect(page.getByLabel("Section du Studio")).toHaveValue("Versions");
    } else {
      await expect(page.getByRole("navigation", { name: "Studio" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Versions" })).toBeVisible();
    }
  }
  expect(new Set(requests)).toEqual(new Set([url]));
  await page.route("**" + url, route => route.abort());
  await page.goto("/");
  await expect(card.locator("svg.cover")).toBeVisible();
  await expect(card.locator("img")).toHaveCount(0);
  await shot("fallback");
  expect(errors).toEqual([]);
});
