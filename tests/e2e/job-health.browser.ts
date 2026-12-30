import assert from "node:assert/strict";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { runDue } from "../../apps/server/src/jobs/runner.js";
import { setupStudio } from "./studio-fixture.js";

function dashboard(names: string[]) {
  const encode = (input: unknown) => Buffer.from(JSON.stringify(input)).toString("base64");
  const cron = new Date(Date.now() + 1_800_000).getUTCMinutes() + " * * * *";
  const jobs = Object.fromEntries(names.map(name => [name, {
    cron, timezone: "Europe/Paris", action: { type: "insert", table: "chiffres", values: { total: 14, note: "synthetic-only" } },
  }]));
  const manifest = { app: "atelier", name: "Suivi de l’équipe", frontend: "web",
    services: { jobs, database: { schema: "schema.yaml" } } };
  const schema = { tables: { chiffres: { visibility: "report", columns: { total: "number", note: "text" } } } };
  const html = Buffer.from("<!doctype html><title>Suivi</title><h1>Relevés</h1>").toString("base64");
  return { manifest, source: { "milk.yaml": encode(manifest), "schema.yaml": encode(schema), "web/index.html": html },
    assets: { "index.html": html } };
}

test("two of three expected reports, a safe handoff, and an actual automatic recovery", async t => {
  const { page, post, pool, origin, modal, button, shot, desktop } = await setupStudio(t);
  const input = dashboard(["visites", "ventes", "facturation"]);
  const { revisionId } = await post("deploy", input);
  await pool.query("update milk.jobs set enabled=true,next_run=now()-interval '2 days' where name <> 'facturation'");
  assert.equal((await runDue(pool))?.rows, 1);
  assert.equal((await runDue(pool))?.rows, 1);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await page.goto("/studio/atelier#taches");
  const panel = page.getByRole("region", { name: "Suivi des sources" });
  const card = page.getByRole("article", { name: "facturation", exact: true });
  const local = (name: string) => card.getByRole("button", { name, exact: true });
  const confirm = (name: string) => modal.getByRole("button", { name, exact: true }).click();
  await expect(panel).toContainText("2 sources à jour sur 3");
  await button("facturation · En pause").click();
  await expect(card).toBeFocused();
  await card.getByText("Diagnostic et suivi").click();
  await local("Copier le diagnostic").click();
  const context = await page.evaluate(() => navigator.clipboard.readText());
  for (const part of ["--if-revision " + revisionId, "--verify --if-version 1 --expect facturation", "mode=draft", "paused"]) {
    assert.ok(context.includes(part));
  }
  assert.doesNotMatch(context, /synthetic-only|visites|ventes|Suivi de l’équipe/);
  await local("Retirer du suivi").click();
  await confirm("Retirer du suivi");
  await expect(panel).toContainText("2 sources à jour sur 2");
  await expect(local("Activer")).toBeVisible();
  await local("Suivre cette source").click();
  await confirm("Suivre cette source");
  await expect(panel).toContainText("2 sources à jour sur 3");
  await local("Tester la tâche").click();
  await confirm("Lancer le test");
  await expect(card.locator(".job-check")).toContainText("Test réussi");
  await expect(panel).toContainText("2 sources à jour sur 3");
  await local("Exécuter maintenant").click();
  await confirm("Exécuter maintenant");
  await expect(page.locator(".job-history")).toContainText("Manuelle");
  await expect(panel).toContainText("2 sources à jour sur 3");
  for (const width of [320, 390, 728, desktop.width]) {
    await page.setViewportSize({ width, height: desktop.height });
    await shot("sources-" + width);
  }
  await local("Activer").click();
  await expect(card.locator(".source-stamp")).toContainText("En attente");
  const waiting = page.getByText("facturation est active. En attente de la première exécution planifiée.");
  await expect(waiting).toBeVisible();
  await expect(panel).toContainText("2 sources à jour sur 3");
  await pool.query("update milk.jobs set next_run=now()-interval '2 days' where name='facturation'");
  assert.equal((await runDue(pool))?.rows, 1);
  await button("Rafraîchir").click();
  await expect(panel).toContainText("3 sources à jour sur 3");
  await expect(waiting).toHaveCount(0);
  await expect(card.locator(".source-stamp")).toContainText("Dernier relevé automatique");
  if (!await local("Copier le diagnostic").isVisible()) await card.getByText("Diagnostic et suivi").click();
  await expect(card.locator(".source-detail")).toContainText(/1 ligne · \d+ ms/);
  await local("Copier le diagnostic").click();
  const updated = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(updated, /1 ligne\(s\) · \d+ ms/);
  assert.doesNotMatch(updated, /synthetic-only|visites|ventes|Suivi de l’équipe/);
  const draft = await post("deploy", { ...input, version: 1, mode: "draft" });
  await page.goto("/studio/atelier?revision=" + draft.revisionId + "#taches");
  await expect(card).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(local("Activer")).toHaveCount(0);
  await expect(card.locator(".source-stamp")).toHaveCount(0);
});

test("a link to one source opens just its actions among eleven reports on a phone", async t => {
  const { page, post, pool, button, shot, mobile } = await setupStudio(t);
  const names = Array.from({ length: 11 }, (_, i) => "ventes_" + String(i + 1).padStart(2, "0"));
  names[10] = "ventes_de_la_semaine_precedente";
  await post("deploy", dashboard(names));
  await pool.query("update milk.jobs set enabled=true,next_run=now()-interval '2 days' where name <> 'ventes_08'");
  for (let i = 0; i < 10; i++) assert.equal((await runDue(pool))?.rows, 1);
  await page.setViewportSize(mobile);
  await page.goto("/studio/atelier?job=ventes_08#taches");
  const card = page.getByRole("article", { name: "ventes_08" });
  await expect(card).toBeFocused();
  await expect(card.getByRole("button", { name: "Activer", exact: true })).toBeVisible();
  await expect(page.locator(".source-controls[open]")).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Suivi des sources" })).toContainText("10 sources à jour sur 11");
  await card.locator(".source-controls > summary").click();
  await expect(page.locator(".source-controls[open]")).toHaveCount(0);
  await expect(page.locator(".source-controls > summary time:visible")).toHaveCount(10);
  await expect(page.locator(".job-counts")).toContainText("Tests manuels facultatifs");
  await expect(page.locator(".job-counts")).not.toContainText("à tester");
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot("sources-eleven-mobile");
  await page.setViewportSize({ width: 320, height: 660 });
  await shot("sources-eleven-narrow");
  await button("ventes_08 · En pause").click();
  await expect(card).toBeFocused();
  await expect(page.locator(".source-controls[open]")).toHaveCount(1);
});
