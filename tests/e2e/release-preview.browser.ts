import assert from "node:assert/strict";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { setupStudio } from "./studio-fixture.js";

test("the library follows a draft and its release with an isolated, read-only rendering", async t => {
  const { page, post, shot, mobile, desktop, requests, modal, button } = await setupStudio(t);
  const encode = (value: unknown) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64");
  const manifest = { app: "studio-meteo", name: "Météo", frontend: "web", services: { database: { schema: "tables.yaml" } } };
  const writes: string[] = [];
  page.on("request", r => {
    if (!r.url().endsWith("/runtime")) return;
    const { request } = r.postDataJSON();
    if (request.op !== "db.query" || !["describe", "select", "aggregate", "series"].includes(request.args.action)) writes.push(request.op);
  });
  async function deploy(label: string, version?: number) {
    const html = encode(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><script src="/sdk.js"></script>
    <style>body{background:#033e43;color:#fff4d4;font:32px system-ui;margin:6vw}
    h1{font-size:7vw;font-weight:450;letter-spacing:-.05em;line-height:1;margin:0 0 40px}
    output{font-size:18px} b{display:block;font-weight:500;opacity:.7}</style></head>
    <body><h1>${label}</h1><b>Vallée du Rhône</b><output id="write"></output>
    <milk-metric label="Stations" table="stations" operation="count" live></milk-metric>
    <script type="module">const result=await milk.from("stations").insert({titre:"Station"});
    document.querySelector("output").textContent=result.error?.code==="FORBIDDEN"?"Lecture seule":"Ouverte";
    </script></body></html>`);
    return post("deploy", { manifest, ...(version !== undefined && { version, mode: "draft" }),
      source: { "milk.yaml": encode(manifest), "web/index.html": html,
        "tables.yaml": encode({ tables: { stations: { visibility: "team", columns: { titre: "text" } } } }) },
      assets: { "index.html": html } });
  }
  await deploy("Soleil");
  await page.goto("/");
  const frame = page.frameLocator(".release-scene iframe");
  await expect(frame.locator("#write")).toHaveText("Lecture seule");
  await expect(frame.locator("milk-metric strong")).toHaveText("0");
  await expect(page.getByRole("link", { name: "Réglages de Météo" })).toHaveAttribute("href", "/studio/studio-meteo");
  await shot("library-release");
  await button("Aperçu de Météo").click();
  await expect(frame.locator("h1")).toHaveText("Soleil");
  const draft = await deploy("Pluie", 1);
  await expect(frame.locator("h1")).toHaveText("Pluie", { timeout: 12500 });
  await expect(modal.getByRole("link", { name: "Ouvrir" })).toHaveAttribute("href", "/apps/studio-meteo/preview/" + draft.revisionId);
  await button("v1").click();
  await expect(frame.locator("h1")).toHaveText("Soleil");
  await button("Brouillon").click();
  await expect(frame.locator("#write")).toHaveText("Lecture seule");
  await shot("library-preview");
  await page.setViewportSize(mobile);
  await button("Téléphone").click();
  await expect(frame.locator("body")).toHaveCSS("font-size", "32px");
  await shot("library-mobile");
  await post("revisions/" + draft.revisionId + "/promote", { version: 1 });
  await expect(modal.getByRole("link", { name: "Ouvrir" })).toHaveAttribute("href", "/apps/studio-meteo", { timeout: 12500 });
  await expect(frame.locator("h1")).toHaveText("Pluie");
  await expect(modal).toContainText("En ligne · v2");
  await page.setViewportSize(desktop);
  await button("Fermer").click();
  await expect(page.locator(".card iframe")).toHaveCount(1);
  assert.deepEqual(writes, []);
  assert.equal(requests.some(r => r.includes("/observation/")), false);
  await page.getByRole("link", { name: "Météo", exact: true }).click();
  await expect(page).toHaveURL(/\/apps\/studio-meteo$/);
  await expect(page.frameLocator("iframe").locator("#write")).toHaveText("Ouverte");
});
