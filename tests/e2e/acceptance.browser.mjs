import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { chromium } from "playwright";
import { consoleGuard } from "./console.ts";
import { installation } from "../composition/installation.mjs";
import { button, confirm, grant, joinWorkspace, link, studioSection } from "./clients.mjs";

const pilots = ["point-du-matin", "pistes", "signal"];
const evidence = mkdtempSync(join(tmpdir(), "milk-e2e-"));
console.log("Private screenshots", evidence);

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`Milk acceptance at ${viewport.width}px`, async t => {
    const secrets = [];
    const site = {
      ...await installation(t),
      secrets,
      guard: consoleGuard(secrets),
      check(text) {
        assert.ok(!secrets.some(value => text.includes(value)), "credential exposed");
      },
    };
    const browser = await chromium.launch({
      args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"],
    });
    t.after(() => browser.close());
    const { origin, root } = site;
    let stage;
    function step(label) {
      stage = label;
      t.diagnostic(label);
    }
    async function capture(page, name, focus) {
      if (focus) {
        await focus.scrollIntoViewIfNeeded();
        await expect(focus).toBeInViewport();
      }
      assert.equal(page.viewportSize().width, viewport.width);
      assert.equal(await page.evaluate(() => innerWidth), viewport.width);
      for (const frame of page.frames()) {
        site.check(await frame.evaluate(() => [
          document.body.innerText,
          ...Array.from(document.querySelectorAll("textarea,input"), field => field.value),
        ].join("\n")));
        await expect.poll(() => frame.evaluate(() => {
          const doc = document.documentElement;
          return doc.scrollWidth - doc.clientWidth;
        })).toBe(0);
      }
      const png = await page.screenshot({ animations: "disabled" });
      writeFileSync(join(evidence, viewport.width + "-" + name + ".png"), png, { flag: "wx" });
    }
    try {
      step("Bootstrap and invite two workspace members");
      const owner = await joinWorkspace(site, browser, viewport, "Alice");
      const admin = owner.page;
      const editor = await joinWorkspace(site, browser, viewport, "Benoit", admin);
      const viewer = await joinWorkspace(site, browser, viewport, "Claire", admin);
      const reader = viewer.page;

      step("Deploy the three private pilots using the owner CLI");
      for (const slug of pilots) {
        const dir = join(root, slug);
        cpSync(join("examples", slug), dir, { recursive: true });
        const live = owner.cli(dir, ["deploy"]);
        assert.equal(live.version, 1);
        assert.equal(live.url, origin + "/apps/" + slug);
      }
      const url = origin + "/apps/pistes";
      viewer.cli(viewer.home, ["checkout", url], "NOT_FOUND");
      await reader.goto("/");
      await expect(reader.getByRole("heading", { name: "Votre première application" })).toBeVisible();
      await capture(reader, "empty");
      await forbidden(reader, "/api/invites", {});

      step("Share live apps and enforce workspace and app roles");
      for (const slug of pilots) await grant(admin, slug, viewer, "viewer");
      await grant(admin, "pistes", editor, "editor");
      await capture(admin, "access");
      viewer.cli(viewer.home, ["checkout", url], "FORBIDDEN");
      await forbidden(reader, "/api/apps/pistes/data/votes");
      await reader.goto("/studio/pistes");
      await expect(reader.getByRole("heading", { name: "Accès à l’application" })).toBeVisible();
      await expect(reader.getByRole("navigation", { name: "Studio" })).toHaveCount(0);
      await reader.goto("/");
      await expect(reader.getByRole("article")).toHaveCount(3);
      await expect(link(reader, "Réglages de Pistes · Gérer")).toHaveCount(0);
      await capture(reader, "shelf");

      step("Read and save a private note with Crispy disconnected");
      const frame = reader.frameLocator("iframe");
      const morning = link(reader, "Point du matin");
      if (viewport.width === 390) await morning.tap();
      else await morning.press("Enter");
      await expect(reader.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
      await expect(frame.locator("#notice")).toContainText("Crispy indisponible");
      await capture(reader, "disconnected", frame.locator("#notice"));
      await button(frame, "Exemples fictifs").click();
      await frame.getByRole("button", { name: /Note privée/ }).first().click();
      const note = "Relire le dossier";
      await frame.getByLabel("Votre note").fill(note);
      await button(frame, "Enregistrer").click();
      await expect(frame.getByRole("button", { name: /Voir ma note/ })).toBeVisible();
      await reader.reload();
      await examples(frame);
      await frame.getByRole("button", { name: /Voir ma note/ }).click();
      await expect(frame.getByLabel("Votre note")).toHaveValue(note);
      await capture(reader, "note");
      await admin.goto("/apps/point-du-matin");
      const ownerFrame = admin.frameLocator("iframe");
      await examples(ownerFrame);
      await expect(ownerFrame.getByRole("button", { name: /Note privée/ }).first()).toBeEnabled();
      await expect(ownerFrame.getByRole("button", { name: /Voir ma note/ })).toHaveCount(0);

      step("Add a Signal observation and retrieve it after reload");
      await reader.goto("/apps/signal");
      await expect(frame.getByText("Aucune observation", { exact: false })).toBeVisible();
      await frame.getByLabel("Observation de l’équipe à cette heure").fill("Vagues longues");
      await button(frame, "Ajouter au journal").click();
      await expect(frame.locator("li")).toHaveText("Vagues longues");
      await reader.reload();
      await expect(frame.locator("li")).toHaveText("Vagues longues");
      await capture(reader, "signal", frame.locator("li"));

      step("Insert and update one team vote in the live iframe");
      await reader.goto(url);
      await expect(frame.getByRole("status")).toContainText("Aucun vote");
      await frame.getByRole("button", { name: /Voter.*Résonance/ }).click();
      await expect(frame.locator("tbody")).toContainText("Claire (vous)");
      await frame.getByRole("button", { name: /Voter.*Floraison/ }).click();
      await expect(frame.locator("tbody")).toContainText("Floraison");
      await reader.reload();
      await liveVote(reader, "Festival Onde", 1);
      await capture(reader, "pistes");
      await capture(reader, "vote", frame.locator("tbody"));

      step("Inspect live data and source instructions as editor");
      const studio = editor.page;
      await studio.goto("/studio/pistes");
      await studioSection(studio, "Données");
      const voter = studio.getByText("Claire", { exact: true });
      await expect(voter).toBeVisible();
      await expect(studio.getByText("bloom", { exact: true })).toBeVisible();
      await capture(studio, "data", voter);
      await studioSection(studio, "Code");
      await expect(studio.getByText("milk deploy --preview --json")).toBeVisible();
      await capture(studio, "code");

      step("Edit checked-out files and propose a preview as editor");
      const base = editor.cli(editor.home, ["checkout", url]);
      const project = join(editor.home, "pistes");
      const index = join(project, "web/index.html");
      const original = readFileSync(index, "utf8");
      assert.equal(original, readFileSync("examples/pistes/web/index.html", "utf8"));
      const revised = "Festival Onde · Édition spéciale";
      writeFileSync(index, original.replace("<h1>Festival Onde</h1>", "<h1>" + revised + "</h1>"));
      const preview = editor.cli(project, ["deploy", "--preview"]);
      assert.equal(preview.url, url + "/preview/" + preview.revisionId);
      editor.cli(project, ["promote", preview.revisionId], "FORBIDDEN");
      // A refresh preserves the editor's deep link to Code. Check that
      // state before switching back to the draft they just uploaded.
      await studio.reload();
      await expect(studio.getByText("milk deploy --preview --json")).toBeVisible();
      await studioSection(studio, "Versions");
      await expect(link(studio, "Voir l’aperçu")).toBeVisible();
      for (const name of ["Accès", "Journal", "Publier", "Restaurer"]) {
        await expect(button(studio, name)).toHaveCount(0);
      }
      await link(studio, "Voir l’aperçu").click();
      const review = studio.frameLocator("iframe");
      await expect(studio.getByText("Données fictives")).toBeVisible();
      await expect(review.getByRole("heading", { level: 1 })).toHaveText(revised);
      await expect(review.getByRole("status")).toContainText("Aucun vote");
      await capture(studio, "preview");
      await review.getByRole("button", { name: /Voter.*Phase/ }).click();
      await expect(review.locator("tbody")).toContainText("Benoit (vous)");
      await forbidden(reader, "/api/apps/pistes/frame", { revisionId: preview.revisionId });
      await reader.goto(preview.url);
      await denied(reader);
      await reader.goto(url);
      await liveVote(reader, "Festival Onde", 1);

      step("Publish as owner and reject stale writes against v1");
      await admin.goto("/studio/pistes");
      await expect(button(admin, "Publier")).toBeVisible();
      await capture(admin, "versions");
      await confirm(admin, admin, "Publier");
      await expect(admin.getByText("Version 2 en ligne.")).toBeVisible();
      editor.cli(project, ["deploy", "--preview"], "VERSION_CONFLICT");
      await refreshFailure(studio, 409, "Conflit");
      await capture(studio, "conflict");
      await reader.reload();
      await liveVote(reader, revised, 2);
      await capture(reader, "published");

      step("Revoke the viewer during playback and reject the next SDK request");
      await studioSection(admin, "Accès");
      const member = admin.getByRole("listitem").filter({ hasText: viewer.email });
      await confirm(member, admin, "Retirer");
      await expect(admin.getByText("Rôle individuel retiré.")).toBeVisible();
      await refreshFailure(reader, 404, "Accès refusé");
      await capture(reader, "revoked");

      step("Restore the original code and verify audit, data and revocation after restart");
      await studioSection(admin, "Versions");
      await confirm(admin, admin, "Restaurer");
      await expect(admin.getByText("Version 3 en ligne.")).toBeVisible();
      await studioSection(admin, "Journal");
      for (const action of ["Aperçu publié", "Version restaurée"]) {
        await expect(admin.getByText(action, { exact: true })).toBeVisible();
      }
      await capture(admin, "journal", admin.getByText("Version restaurée", { exact: true }));
      await site.restart();
      await reader.reload();
      await denied(reader);
      await studio.goto(url);
      await liveVote(studio, "Festival Onde", 3);
      await capture(studio, "restored");
      const restored = editor.cli(editor.home, ["checkout", url, "--into", "restored"]);
      assert.equal(restored.version, 3);
      assert.equal(restored.revisionId, base.revisionId);
      assert.equal(readFileSync(join(editor.home, "restored/web/index.html"), "utf8"), original);

      step("Revoke the editor device token without ending the browser session");
      await studio.goto("/tokens");
      await confirm(studio, studio, "Révoquer");
      await expect(studio.getByText(/pas encore de jeton/)).toBeVisible();
      editor.cli(editor.home, ["checkout", url, "--into", "blocked"], "UNAUTHORIZED");
      await studio.goto("/studio/pistes");
      await expect(link(studio, "Ouvrir la v3")).toBeVisible();

      step("Check browser consoles for credential exposure and uncaught errors");
      assert.ok(site.guard.safe());
      assert.ok(!site.pageError);
    } catch (error) {
      // Playwright errors can include filled values, invitation links and signed frame URLs.
      const lines = error.stack?.match(/(?:clients|acceptance.browser)\.mjs:\d+:\d+/g);
      throw new Error(`${stage} failed at ${lines?.join(", ")}`);
    }
  });
}

async function examples(frame) {
  await expect(frame.locator("#notice")).toContainText("Crispy indisponible");
  await button(frame, "Exemples fictifs").click();
}

async function denied(page) {
  await expect(page.getByRole("alert")).toContainText("Accès refusé");
  await expect(page.locator("iframe")).toHaveCount(0);
}

async function liveVote(page, title, version) {
  const app = page.frameLocator("iframe");
  await page.getByRole("button", { name: "Options Milk" }).click();
  await expect(page.getByRole("status")).toContainText("En ligne · v" + version);
  await page.keyboard.press("Escape");
  await expect(app.getByRole("heading", { level: 1 })).toHaveText(title);
  await expect(app.getByRole("status")).toHaveText("1 vote");
  await expect(app.locator("tbody")).toContainText("Claire");
  await expect(app.locator("tbody")).toContainText("Floraison");
}

// Exercise server authorization even when the UI correctly hides an action.
async function forbidden(page, path, body) {
  const status = await page.evaluate(async ({ path, body }) => {
    const response = await fetch(path, body && {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return response.status;
  }, { path, body });
  assert.equal(status, 403);
}

async function refreshFailure(page, status, message) {
  const [response] = await Promise.all([
    page.waitForResponse("/api/apps/pistes/runtime"),
    button(page.frameLocator("iframe"), "Actualiser").click(),
  ]);
  assert.equal(response.status(), status);
  await expect(page.getByRole("alert")).toContainText(message);
  await expect(page.locator("iframe")).toHaveCount(0);
}
