import assert from "node:assert/strict";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { random } from "../tenant-runtime/fixture.js";
import { setupStudio } from "./studio-fixture.js";

test("Stock starts at seven, records a viewer's withdrawal once and protects the last part", async t => {
  const { page, browser, post, origin, mobile } = await setupStudio(t);
  const peer = await browser.newPage({ baseURL: origin, viewport: mobile, locale: "fr-FR", timezoneId: "Europe/Paris" });
  const { token } = await post("invites", {});
  const joined = await peer.request.post("/api/join", {
    data: { token, name: "Basile", email: "basile@example.org", password: random() }, headers: { origin },
  });
  assert.equal(joined.status(), 200);
  const { user } = await joined.json();
  await post("starters", { template: "stock", slug: "atelier" });
  const access = await page.request.put("/api/apps/atelier/members/" + user.id, { data: { role: "viewer" }, headers: { origin } });
  assert.equal(access.status(), 200);
  const owner = page.frameLocator("iframe");
  const viewer = peer.frameLocator("iframe");
  await page.goto("/apps/atelier");
  await owner.getByRole("button", { name: "Ajouter une pièce" }).click();
  await owner.getByLabel("Nom").fill("Patins de frein");
  await owner.getByLabel("Quantité de départ").fill("7");
  await owner.getByLabel("Minimum", { exact: true }).fill("10");
  await owner.getByRole("button", { name: "Enregistrer" }).click();
  await expect(owner.locator(".step b")).toHaveText("7");
  await expect(owner.locator("#history")).toBeHidden();

  await peer.goto("/apps/atelier");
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
