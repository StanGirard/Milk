import assert from "node:assert/strict";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { setupStudio } from "./studio-fixture.js";

type Studio = Awaited<ReturnType<typeof setupStudio>>;
const studio = "/studio/atelier";
const live = "/apps/atelier";
const url = (revision: string) => studio + "?revision=" + revision;

async function upload({ post }: Studio, label: string, version?: number, firstDraft = false) {
  const manifest = { app: "atelier", name: "Atelier démo", frontend: "web" };
  const html = Buffer.from('<!doctype html><html lang="fr"><meta charset="utf-8"><title>Atelier</title><body><h1>' +
    label + '</h1></body></html>').toString("base64");
  const result = await post("deploy", {
    manifest, version, ...((version !== undefined || firstDraft) && { mode: "draft" }),
    assets: { "index.html": html },
    source: { "milk.yaml": Buffer.from(JSON.stringify(manifest)).toString("base64"), "web/index.html": html },
  });
  return String(result.revisionId);
}

test("library links, search and Enter use the only draft or offer a choice without selecting the latest", async t => {
  const fixture = await setupStudio(t);
  const { page, button, shot, requests } = fixture;
  await upload(fixture, "Version en ligne");
  const first = await upload(fixture, "Brouillon initial", 1);
  await page.goto("/");
  const launch = page.locator("article.card a.launch");
  const badge = page.locator("article.card a.draft-badge");
  await expect(launch).toHaveAttribute("href", live);
  await expect(page.getByRole("link", { name: "Gérer Atelier démo" })).toHaveText("Gérer");
  await expect(badge).toHaveAttribute("href", url(first));
  await button("Brouillons").click();
  await expect(launch).toHaveAttribute("href", url(first));
  const search = page.getByLabel("Rechercher une application");
  await search.fill("demo atelier");
  await search.press("Enter");
  await expect(page).toHaveURL(url(first));
  await expect(page.getByLabel("Révision de travail")).toHaveValue(first);
  await expect(page.frameLocator("iframe").locator("h1")).toHaveText("Brouillon initial");
  await upload(fixture, "Brouillon récent", 1);
  await page.goBack();
  await expect(search).toHaveValue("demo atelier");
  await expect(button("Brouillons")).toHaveAttribute("aria-pressed", "true");
  await expect(badge).toHaveText("2 brouillons");
  await button("Afficher en liste").click();
  await expect(launch).toHaveAttribute("href", studio);
  await expect(badge).toHaveAttribute("href", studio);
  await page.setViewportSize({ width: 320, height: 740 });
  await shot("draft-library-list");
  await search.press("Enter");
  await expect(page).toHaveURL(studio);
  await expect(page.getByRole("heading", { name: /Choisir un brouillon/ })).toBeVisible();
  await expect(page.locator("article[data-focused=true], iframe")).toHaveCount(0);
  await expect(button("Publier")).toHaveCount(0);
  await shot("draft-choice-mobile");
  await button("Comparer les aperçus").click();
  const screen = page.frameLocator("iframe").locator("h1");
  await expect(screen).toHaveText("Brouillon récent");
  await button("Brouillon suivant").click();
  await expect(screen).toHaveText("Brouillon initial");
  await expect(page.getByRole("group", { name: "Parcourir les brouillons" })).toContainText("Aperçu 2 sur 2");
  await expect(page.locator(".draft-comparison .release-canvas")).toBeInViewport({ ratio: 0.99 });
  await expect(button("Examiner")).toBeInViewport({ ratio: 0.99 });
  await expect(page).toHaveURL(studio);
  await expect(page.locator("article[data-focused=true]")).toHaveCount(0);
  await expect(button("Publier")).toHaveCount(0);
  await expect(button("Écarter")).toHaveCount(0);
  await shot("draft-browse-mobile");
  await button("Brouillon précédent").click();
  await expect(screen).toHaveText("Brouillon récent");
  await button("Revenir à la liste").click();
  await expect(page.locator("iframe")).toHaveCount(0);
  await button("Comparer les aperçus").click();
  await button("Brouillon suivant").click();
  const proposal = page.getByRole("article", { name: "Brouillon " + first });
  await proposal.getByRole("button", { name: "Examiner" }).click();
  await expect(page).toHaveURL(url(first));
  await expect(proposal).toHaveAttribute("data-focused", "true");
  await expect(page.frameLocator("iframe").locator("h1")).toHaveText("Brouillon initial");
  assert.ok(requests.every(path => !path.includes("/observation/") && !path.includes("/promote")));
});

test("compare, hand off and confirm B even when A is newer, then share the stable release", async t => {
  const fixture = await setupStudio(t);
  const { page, origin, review, button, modal, shot, desktop } = fixture;
  const initial = await upload(fixture, "Version en ligne");
  const b = await upload(fixture, "Proposition B", 1);
  const a = await upload(fixture, "Proposition A", 1);
  const report = await review(b);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await page.goto(report.studioUrl);
  const target = page.getByRole("article", { name: "Brouillon " + b });
  const screen = page.frameLocator(".draft-comparison iframe").locator("h1");
  await expect(screen).toHaveText("Proposition B");
  await expect(page.getByRole("link", { name: "Ouvrir la version en ligne" })).toHaveAttribute("href", live);
  await button("En ligne · v1").click();
  await expect(screen).toHaveText("Version en ligne");
  await expect(button("Publier")).toHaveCount(0);
  await button("Revenir au brouillon").click();
  await expect(screen).toHaveText("Proposition B");
  await expect(page).toHaveURL(report.studioUrl);
  await button("Copier le lien d’examen").click();
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await expect.poll(clipboard).toBe(report.studioUrl);
  for (const id of [a, b]) {
    const copy = page.getByRole("article", { name: "Brouillon " + id })
      .getByRole("button", { name: "Demander une correction" });
    await expect(copy).toHaveAccessibleDescription("Brouillon · " + id.slice(0, 8));
    await copy.click();
    await expect.poll(clipboard).toContain("basedOn=" + id);
    const context = await clipboard();
    for (const required of [live + "/preview/" + id, "revisionId=" + id, "--if-revision " + id, "expectedVersion=1", "mode=draft",
      "relis get_app avec le nouveau revisionId", "review.studioUrl", "reviewUrl"]) {
      assert.ok(context.includes(required));
    }
    assert.ok(![initial, id === b ? a : b, "Atelier démo", "Proposition"].some(text => context.includes(text)));
  }
  await expect(page.getByLabel("Révision de travail")).toHaveValue(b);
  for (const width of [320, 390, 728, desktop.width]) {
    await page.setViewportSize({ width, height: desktop.height });
    await page.locator(".draft-comparison").scrollIntoViewIfNeeded();
    await shot("draft-comparison-" + width);
  }
  await target.getByRole("button", { name: "Publier" }).click();
  await expect(modal).toContainText(b);
  await expect(modal).toContainText("Un autre brouillon deviendra obsolète.");
  await expect(modal).toContainText("Les données de test resteront séparées");
  await page.setViewportSize({ width: 320, height: 740 });
  await shot("draft-confirmation-mobile");
  await modal.getByRole("button", { name: "Publier", exact: true }).click();
  await expect(page.getByText("Version 2 en ligne.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Partager" })).toHaveAttribute("href", "#acces");
  const current = await (await page.request.get("/api/apps/atelier")).json();
  assert.equal(current.revisionId, b);
  await page.getByRole("link", { name: "Partager" }).click();
  await expect(page).toHaveURL(studio + "#acces");
  await page.goto(url(a));
  await expect(page.getByRole("heading", { name: "Cette révision n’est plus disponible" })).toBeVisible();
  await expect(button("Publier")).toHaveCount(0);
});

test("back and forward navigation restore the exact draft when the Studio remains mounted", async t => {
  const fixture = await setupStudio(t);
  const { page, modal, button } = fixture;
  await upload(fixture, "Version en ligne");
  const b = await upload(fixture, "Proposition B", 1);
  const a = await upload(fixture, "Proposition A", 1);
  await page.goto(url(b));
  const current = page.getByLabel("Révision de travail");
  await expect(current).toHaveValue(b);
  await page.getByRole("link", { name: "Qui a publié ?" }).click();
  await expect(page).toHaveURL(url(b) + "#journal");
  await current.selectOption(a);
  await expect(current).toHaveValue(a);
  await page.goBack();
  await expect(page).toHaveURL(url(b));
  await expect(current).toHaveValue(b);
  await expect(page.frameLocator(".draft-comparison iframe").locator("h1")).toHaveText("Proposition B");
  await button("Publier").click();
  await expect(modal).toContainText(b);
  await modal.getByRole("button", { name: "Annuler" }).click();
  await page.goForward();
  await expect(page).toHaveURL(url(a) + "#journal");
  await expect(current).toHaveValue(a);
});

test("approval refreshes visitor access and refuses a change after the confirmation opens", async t => {
  const fixture = await setupStudio(t);
  const { page, modal, origin, button } = fixture;
  const revisionId = await upload(fixture, "Version en ligne");
  const draft = await upload(fixture, "Proposition", 1);
  await page.goto(url(draft));
  await expect(button("Publier")).toBeVisible();
  const set = async (shareId: string | null, fields: object | null) => {
    const response = await page.request.put("/api/apps/atelier/public-access", {
      data: { version: 1, revisionId, shareId, fields }, headers: { origin, "X-Milk-Visibility": "2" },
    });
    assert.equal(response.status(), 200);
    return (await response.json()).shareId;
  };
  const share = await set(null, {});
  await button("Publier").click();
  await expect(modal).toContainText("visible sans compte Milk");
  await set(share, null);
  await modal.getByRole("button", { name: "Publier", exact: true }).click();
  await expect(modal.getByRole("alert")).toContainText("Conflit");
  await expect(modal.getByRole("button", { name: "Publier", exact: true })).toBeDisabled();
  assert.equal((await (await page.request.get("/api/apps/atelier")).json()).revisionId, revisionId);
});

test("two drafts before first publication require a choice and a changed base cancels approval", async t => {
  const fixture = await setupStudio(t);
  const { page, post, button, modal, requests, shot } = fixture;
  const first = await upload(fixture, "Proposition initiale", undefined, true);
  const second = await upload(fixture, "Proposition suivante", 0);
  await page.goto(live);
  await expect(page).toHaveURL(studio);
  await expect(page.getByRole("heading", { name: /Choisir un brouillon/ })).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);
  await page.goto("/");
  await expect(page.locator("article.card a.launch")).toHaveAttribute("href", studio);
  await page.locator(".draft-badge").click();
  await expect(page.getByRole("heading", { name: /Choisir un brouillon/ })).toBeVisible();
  await expect(page.getByLabel("Révision de travail")).toHaveCount(0);
  await expect(page.locator("iframe")).toHaveCount(0);
  assert.ok(requests.every(path => !path.includes("/review/")));
  await shot("draft-first-choice");
  await page.getByRole("article", { name: "Brouillon " + first }).getByRole("button", { name: "Examiner" }).click();
  await expect(page.getByLabel("Révision de travail")).toHaveValue(first);
  await button("Publier").click();
  const confirm = modal.getByRole("button", { name: "Publier", exact: true });
  await expect(confirm).toBeEnabled();
  await post("revisions/" + second + "/promote", { version: 0 });
  await confirm.click();
  await expect(modal.getByRole("alert")).toContainText("Conflit");
  await expect(confirm).toBeDisabled();
  await modal.getByRole("link", { name: "Réexaminer les versions" }).click();
  await expect(page.getByText("Aucun aperçu en attente")).toBeVisible();
  assert.equal((await (await page.request.get("/api/apps/atelier")).json()).revisionId, second);
});

test("an editor gets a safe manual handoff and a viewer only sees the published app", async t => {
  const fixture = await setupStudio(t);
  const { browser, page, origin, password, post, mobile } = fixture;
  await upload(fixture, "Version en ligne");
  const id = await upload(fixture, "Contenu de la proposition", 1);
  const member = await browser.newPage({ baseURL: origin, viewport: mobile });
  const email = "lou@example.test";
  const { token } = await post("invites", { email });
  const joined = await member.request.post("/api/join", {
    headers: { origin }, data: { name: "Lou", email, token, password },
  });
  assert.equal(joined.status(), 200);
  const { user } = await joined.json();
  async function grant(role: "viewer" | "editor") {
    const response = await page.request.put("/api/apps/atelier/members/" + user.id, { headers: { origin }, data: { role } });
    assert.equal(response.status(), 200);
  }
  await grant("editor");
  await member.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await member.route("**/api/apps/atelier/review/" + id, async route => {
    const response = await route.fetch();
    const review = await response.json();
    review.diagnostics.push({ code: "EXAMPLE_WARNING", line: 42, severity: "warning",
      message: "texte confidentiel", file: "exemple-confidentiel.js" });
    await route.fulfill({ json: review });
  });
  let resolve!: () => void;
  const delayed = new Promise<void>(done => { resolve = done; });
  await member.route("**/api/apps/atelier/problems", async route => {
    await delayed;
    await route.fulfill({ json: { problems: [{
      revisionId: id, message: "note confidentielle", count: 1, lastSeenAt: "2026-03-06T09:30:00Z",
    }] } });
  });
  await member.goto("/");
  await expect(member.locator(".manage")).toHaveText("Gérer");
  await member.locator(".draft-badge").click();
  await expect(member).toHaveURL(url(id));
  await expect(member.locator(".review-verdict")).toContainText("À valider par le propriétaire");
  await expect(member.getByRole("button", { name: /Publier|Restaurer|Écarter/ })).toHaveCount(0);
  await member.getByRole("button", { name: "Demander une correction" }).click();
  const handoff = await member.getByLabel("Contexte du projet").inputValue();
  resolve();
  await expect(member.getByText("1 erreur relevée")).toBeVisible();
  await expect(member.getByLabel("Contexte du projet")).toHaveValue(handoff);
  assert.ok(handoff.includes("basedOn=" + id) && handoff.includes("EXAMPLE_WARNING · ligne 42"));
  assert.ok(!handoff.includes("confidentiel") && !handoff.includes("Contenu de la proposition"));
  await grant("viewer");
  await member.goto("/");
  await expect(member.locator(".launch")).toHaveAttribute("href", live);
  await expect(member.locator(".manage, .draft-badge")).toHaveCount(0);
  await member.goto(url(id));
  await expect(member.getByRole("heading", { name: "Accès à l’application" })).toBeVisible();
  await expect(member.locator(".agent-copy, .draft-comparison")).toHaveCount(0);
});

test("count-only library data and a draft discarded between review and approval never select a substitute", async t => {
  const fixture = await setupStudio(t);
  const { page, post, button, modal, requests } = fixture;
  await upload(fixture, "Version en ligne");
  const id = await upload(fixture, "Proposition à écarter", 1);
  await page.route("**/api/apps", async route => {
    const response = await route.fetch();
    const body = await response.json();
    delete body.apps[0].latestDraft;
    await route.fulfill({ json: body });
  });
  await page.goto("/");
  await button("Brouillons").click();
  await expect(page.locator("article.card a.launch")).toHaveAttribute("href", studio);
  await expect(page.locator("article.card a.draft-badge")).toHaveAttribute("href", studio);
  await page.goto(url(id));
  await expect(page.getByLabel("Révision de travail")).toHaveValue(id);
  await post("apps/atelier/discard/" + id, { version: 1 });
  await upload(fixture, "Autre proposition", 1);
  await button("Publier").click();
  await expect(modal.getByRole("alert")).toContainText("Examinez à nouveau");
  await expect(modal.getByRole("button", { name: "Publier", exact: true })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Cette révision n’est plus disponible" })).toBeVisible();
  assert.ok(requests.every(path => !path.includes("/promote")));
});
