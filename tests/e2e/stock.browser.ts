import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { random } from "../tenant-runtime/fixture.js";
import { setupStudio } from "./studio-fixture.js";

test("Stock on mobile, from two private drafts to the right colleague and a single last withdrawal", async t => {
  const { page, browser, post, origin, mobile, button, modal } = await setupStudio(t);
  const capture = async (name: string, screen = page) => {
    const dir = process.env.CONTROL_SCREENSHOTS;
    if (!dir) return;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await screen.screenshot({ path: join(dir, name + ".png"), animations: "disabled" });
  };
  await page.setViewportSize(mobile);
  const peer = await browser.newPage({ baseURL: origin, viewport: mobile, locale: "fr-FR", timezoneId: "Europe/Paris" });
  const { token } = await post("invites", {});
  const joined = await peer.request.post("/api/join", {
    data: { token, name: "Basile", email: "basile@example.org", password: random() }, headers: { origin },
  });
  assert.equal(joined.status(), 200);
  const { user } = await joined.json();
  await post("starters", { template: "stock", slug: "atelier" });
  const path = "/api/apps/atelier";
  const original = await (await page.request.get(path + "/checkout")).json();
  async function propose(title: string) {
    const source: Record<string, string> = { ...original.source };
    const html = Buffer.from(source["web/index.html"], "base64").toString();
    source["web/index.html"] = Buffer.from(html.replaceAll("Stock de l’atelier", title)).toString("base64");
    const assets = Object.fromEntries(Object.entries(source).filter(([key]) => key.startsWith("web/"))
      .map(([key, data]) => [key.slice(4), data]));
    return post("deploy", { manifest: original.manifest, version: original.version, mode: "draft", source, assets });
  }
  const chosen = await propose("Stock des vélos");
  await propose("Stock de la réserve");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await page.goto("/");
  await page.locator("article.card a.draft-badge").click();
  await button("Comparer les aperçus").click();
  const owner = page.frameLocator("iframe");
  const viewer = peer.frameLocator("iframe");
  await expect(owner.locator("h1")).toHaveText("Stock de la réserve");
  await button("Brouillon suivant").click();
  await expect(owner.locator("h1")).toHaveText("Stock des vélos");
  await expect(button("Publier")).toHaveCount(0);
  await capture("stock-compare");
  await button("Examiner").click();
  await expect(page.getByLabel("Révision de travail")).toHaveValue(chosen.revisionId);
  await page.getByRole("article", { name: "Brouillon " + chosen.revisionId })
    .getByRole("button", { name: "Demander une correction" }).click();
  assert.ok((await page.evaluate(() => navigator.clipboard.readText())).includes("basedOn=" + chosen.revisionId));
  await button("Publier").click();
  await expect(modal).toContainText(chosen.revisionId);
  await expect(modal).toContainText("accès individuel");
  await expect(modal).toContainText("Un autre brouillon deviendra obsolète.");
  const publish = modal.getByRole("button", { name: "Publier", exact: true });
  await expect(publish).toBeEnabled();
  await capture("stock-confirm");
  await publish.click();
  await expect(page.getByText("Version 2 en ligne.")).toBeVisible();
  const release = await (await page.request.get(path)).json();
  assert.equal(release.revisionId, chosen.revisionId);
  assert.equal((await peer.request.get("/api/public/atelier")).status(), 404);
  await page.getByRole("link", { name: "Partager", exact: true }).click();
  await page.getByLabel("Membre", { exact: true }).selectOption(user.id);
  await expect(page.getByLabel("Rôle", { exact: true })).toHaveValue("viewer");
  await button("Accorder l’accès").click();
  assert.equal((await peer.request.get(path)).status(), 404);
  await modal.getByRole("button", { name: "Accorder l’accès", exact: true }).click();
  await button("Copier le lien privé").click();
  const shared = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(shared, origin + "/apps/atelier");
  await expect(page.locator(".share-result")).toContainText("Basile peut ouvrir la v2 · Utilisateur");
  await capture("stock-share");
  await page.goto("/apps/atelier");
  await owner.getByRole("button", { name: "Ajouter une pièce" }).click();
  await owner.getByLabel("Nom").fill("Patins de frein");
  await owner.getByLabel("Quantité de départ").fill("7");
  await owner.getByLabel("Minimum", { exact: true }).fill("10");
  await owner.getByRole("button", { name: "Enregistrer" }).click();
  await expect(owner.locator(".step b")).toHaveText("7");
  await expect(owner.locator("#history")).toBeHidden();

  await peer.goto(shared);
  await expect(viewer.locator("h1")).toHaveText("Stock des vélos");
  await expect(peer.locator('a[href^="/studio/"]')).toHaveCount(0);
  const take = (app: typeof viewer) => app.getByRole("button", { name: "Prendre une pièce : Patins de frein" }).click();
  await expect(viewer.locator(".step b")).toHaveText("7");
  await take(viewer);
  await expect(viewer.locator("#last")).toContainText("Vous avez pris 1 × patins de frein");
  await page.reload();
  await expect(owner.locator(".step b")).toHaveText("6");
  await expect(owner.locator("#items")).toContainText("4 à commander");
  await owner.locator("summary").click();
  await expect(owner.locator("#movements li")).toHaveCount(1);
  await expect(owner.locator("#movements li")).toContainText("Sortie · 1 × patins de frein · Basile");
  await capture("stock-after");

  for (let i = 0; i < 5; i++) await take(owner);
  await expect(owner.locator("#movements li")).toHaveCount(6);
  await peer.reload();
  await expect(viewer.locator(".step b")).toHaveText("1");
  const reply = (session: typeof peer) => session.waitForResponse(response =>
    response.url().endsWith("/api/apps/atelier/runtime") && response.request().postDataJSON().request.args.action === "increment");
  const [a, b] = await Promise.all([reply(page), reply(peer), take(owner), take(viewer)]);
  const results = await Promise.all([a.json(), b.json()]);
  assert.deepEqual(results.map(result => result.data.length).sort(), [0, 1]);
  await page.reload();
  await expect(owner.locator(".step b")).toHaveText("0");
  await expect(owner.locator("#movements li")).toHaveCount(7);
});
