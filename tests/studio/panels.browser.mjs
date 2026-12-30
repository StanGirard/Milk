import { test } from "node:test";
import { expect } from "@playwright/test";
import { fixture } from "./fixture.mjs";

test("the wheel over Avancé reaches the last Studio tool and can scroll back out of the sidebar", async t => {
  const { page, button } = await fixture(t);
  await page.setViewportSize({ width: 1360, height: 800 });
  await page.goto("/studio/signal#acces");
  await button("Supprimer").waitFor();
  await button("Avancé").click();
  await expect(button("Avancé")).toHaveAttribute("aria-expanded", "true");
  // Keep the pointer over the toggle. Locator.hover() would scroll it into view for us.
  await page.mouse.wheel(0, 480);
  await expect(button("Éditeur")).toBeInViewport({ ratio: 1 });
  await page.mouse.wheel(0, -480);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);

  // On a short screen the menu and the page share a single scroll range.
  await page.setViewportSize({ width: 1360, height: 460 });
  const nav = page.getByRole("navigation", { name: "Studio" });
  await expect.poll(() => nav.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
  const box = await nav.boundingBox();
  await page.mouse.move(box.x + 30, box.y + 40);
  await page.mouse.wheel(0, 500);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  await expect(button("Éditeur")).toBeInViewport({ ratio: 1 });
  await button("Éditeur").focus();
  await expect(button("Éditeur")).toBeFocused();
  await page.mouse.wheel(0, -600);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
});

test("owner review, typed reads, empty tables, copy, access, conflicts, activation history", async (t) => {
  const { page, state, button, shot, baseURL } = await fixture(t);
  await page.goto("/studio/signal");
  await expect(page.getByText(/column notes/)).toBeVisible();
  await expect(page.getByText(/connector appels/)).toBeVisible();
  await shot("studio");
  await button("Données").click();
  await expect(page.getByText(/Personnelles/)).toBeVisible();
  await expect(page).toHaveURL(/#donnees$/);
  await page.reload();
  await expect(button("Données")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("À relire")).toBeVisible();
  await page.getByText(/Exemple TypeScript/).click();
  await expect(page.getByText(/select\("id, texte"\)/)).toBeVisible();
  await shot("data");
  await page.getByLabel("Table", { exact: true }).selectOption("pistes");
  await expect(page.getByText(/Partagées/)).toBeVisible();
  await expect(page.getByText(/Aucune ligne/)).toBeVisible();
  await expect(page.getByText("À relire")).toHaveCount(0);
  await expect(button("Code")).toHaveCount(0);
  await expect(button("Avancé")).toHaveAttribute("aria-expanded", "false");
  await button("Avancé").click();
  await button("Code").click();
  await expect(page).toHaveURL(/#code$/);
  await page.reload();
  await expect(button("Avancé")).toHaveAttribute("aria-expanded", "true");
  await expect(button("Code")).toHaveAttribute("aria-pressed", "true");
  await button("Copier les sources").click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "milk checkout " + baseURL + "apps/signal --if-revision current --into signal-v2\ncd signal-v2",
  );
  await expect(page.getByText("milk deploy --preview --json")).toBeVisible();
  await expect(page.getByText("Données fictives · local et aperçu")).toBeVisible();
  await button("Copier les données fictives").click();
  expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toEqual({
    appels: { crispy_find_tenders: { count: 0, tenders: [] } },
  });
  await shot("studio-code");
  await button("Accès").click();
  await expect(page.locator("option[value=disabled]")).toHaveCount(0);
  await page.getByLabel("Membre", { exact: true }).selectOption("b");
  await page.getByLabel("Rôle").selectOption("editor");
  const confirm = (name) => page.getByRole("dialog").getByRole("button", { name, exact: true }).click();
  await button("Accorder l’accès").click();
  await confirm("Annuler");
  expect(state.app.members).toHaveLength(1);
  await button("Accorder l’accès").click();
  await confirm("Accorder l’accès");
  await expect(button("Retirer")).toBeVisible();
  expect(state.app.members[1].role).toBe("editor");
  await button("Retirer").click();
  await confirm("Retirer");
  await expect(page.getByText("Rôle individuel retiré.")).toBeVisible();
  expect(state.app.members).toHaveLength(1);
  await button("Avancé").click();
  await button("Journal").click();
  await expect(page.getByText("Aperçu publié")).toBeVisible();
  await expect(page.getByText("Propriété transférée")).toBeVisible();
  await button("Versions").click();
  state.fail["/api/revisions/proposal/promote"] = 409;
  await button("Publier").click();
  await confirm("Publier");
  await expect(page.getByRole("alert")).toContainText("Conflit");
  await expect(page.getByRole("dialog")).toContainText("proposal");
  await confirm("Annuler");
  state.fail = {};
  await button("Actualiser").click();
  await button("Publier").click();
  await confirm("Publier");
  await expect(page.getByText("Version 3 en ligne.")).toBeVisible();
  await page.locator("li").filter({ hasText: "original" }).getByText("Restaurer").click();
  await confirm("Restaurer");
  await expect(page.getByText("Version 4 en ligne.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Ouvrir la v4")).toBeVisible();
});

test("data pages remain navigable when the server omits the count", async t => {
  const { page, button, shot } = await fixture(t, true);
  let length = 52;
  let counted = false;
  await page.route("**/api/apps/signal/data/notes?*", route => {
    const params = new URL(route.request().url()).searchParams;
    const start = Number(params.get("offset"));
    const limit = Number(params.get("limit"));
    const rows = Array.from({ length }, (_, i) => ({ id: String(i + 1), texte: "Note " + (i + 1) }))
      .slice(start, start + limit);
    return route.fulfill({ json: { rows, ...(counted && { total: length }) } });
  });

  await page.goto("/studio/signal#donnees");
  const next = button("Page suivante");
  const prev = button("Page précédente");
  await expect(page.getByText("Note 50", { exact: true })).toBeVisible();
  await expect(next).toBeEnabled();
  await expect(prev).toBeDisabled();
  await expect(page.getByText("Lignes 1–50", { exact: true })).toBeVisible();
  await next.click();
  await expect(page.getByText("Lignes 51–52", { exact: true })).toBeVisible();
  await expect(page.getByText("Note 52", { exact: true })).toBeVisible();
  await expect(next).toBeDisabled();
  await shot("data-page");
  // An exact multiple can end with an empty page when the count is unknown.
  length = 50;
  await prev.click();
  await next.click();
  await expect(page.getByText("Aucune autre ligne.")).toBeVisible();
  await expect(next).toBeDisabled();
  counted = true;
  await prev.click();
  await expect(page.getByText("1–50 sur 50 lignes")).toBeVisible();
  await expect(next).toBeDisabled();
  await page.getByLabel("Lignes par page").selectOption("25");
  await next.click();
  await expect(page.getByText("26–50 sur 50 lignes")).toBeVisible();
  await expect(next).toBeDisabled();
  await button("texte").click();
  await expect(page.getByText("1–25 sur 50 lignes")).toBeVisible();
  await expect(prev).toBeDisabled();
});

test("each version shows the errors met in browsers, ready to hand to an agent", async (t) => {
  const { page, state, button, shot } = await fixture(t);
  const seen = { lastSeenAt: "2026-03-06T09:30:00Z" };
  state.problems = [
    { ...seen, revisionId: "current", message: "Uncaught TypeError: x is undefined", file: "web/app.js", line: 12, count: 3 },
    { ...seen, revisionId: "current", message: "Blocked by the player: https://cdn.example.org", count: 1 },
    { ...seen, revisionId: "original", message: "Old error", count: 1 },
  ];
  await page.goto("/studio/signal");
  await page.getByText("2 erreurs relevées").click();
  await expect(page.getByText("Old error")).toHaveCount(0);
  await expect(page.getByText(/erreurs? relevée/)).toHaveCount(1);
  await shot("problems");
  await button("Copier les erreurs").click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "Uncaught TypeError: x is undefined (web/app.js:12) · 3 fois\nBlocked by the player: https://cdn.example.org",
  );
  // The list is a help. Its failure leaves the versions usable.
  state.fail["/api/apps/signal/problems"] = 503;
  await page.reload();
  await expect(page.getByText("Ouvrir la v2")).toBeVisible();
  await expect(page.getByText(/relevée/)).toHaveCount(0);
});

test("mobile editor, obsolete preview, admin reader and expired access", async (t) => {
  const { page, state, button, shot } = await fixture(t, true);
  state.app.role = "editor";
  await page.goto("/studio/signal#acces");
  await expect(page.getByLabel("Section du Studio")).toHaveValue("Versions");
  await expect(page.getByText("Voir l’aperçu")).toBeVisible();
  await shot("studio");
  for (const name of ["Accès", "Journal", "Publier", "Restaurer"]) await expect(button(name)).toHaveCount(0);
  state.app.version++;
  await button("Actualiser").tap();
  await expect(page.getByText(/Obsolète/)).toBeVisible();
  await expect(page.getByText("Voir l’aperçu")).toHaveCount(0);
  await page.getByLabel("Section du Studio").selectOption("Données");
  await expect(page.getByText("À relire")).toBeVisible();
  await shot("data");
  state.app.role = "viewer";
  state.requests.length = 0;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Accès à l’application" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Studio" })).toHaveCount(0);
  // Session and organization must resolve before the parallel Studio reads.
  expect(state.requests.slice(0, 2)).toEqual(["/api/me", "/api/organizations"]);
  expect(state.requests.slice(2).sort()).toEqual(["/api/apps/signal", "/api/options"]);
  state.fail["/api/apps/signal"] = 401;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Se connecter" })).toBeVisible();
});

test("personal connections remain usable from the app without an import wizard", async (t) => {
  const { page, state, button, shot } = await fixture(t);
  await page.goto("/connections");
  await expect(page.getByText("Services de l’organisation")).toBeVisible();
  expect(state.requests).not.toContain("/api/connectors");
  state.fail["/api/connectors"] = 503;
  await page.goto("/connections?personal=crispy%401#comptes");
  await expect(button("Réessayer")).toBeVisible();
  state.fail = {};
  await button("Réessayer").click();
  await button("Connecter").click();
  const password = page.locator("input[type=password]");
  await password.fill(state.token);
  await button("Confirmer la connexion").click();
  await expect(button("Révoquer")).toBeVisible();
  expect(state.connected).toBe(true);
  await page.reload();
  await button("Révoquer").click();
  await page.getByRole("dialog").getByText("Révoquer", { exact: true }).click();
  await expect(button("Connecter")).toBeVisible();
  expect(state.connections).toEqual([]);
  await expect(button("Importer un serveur MCP")).toHaveCount(0);
  expect(state.requests).not.toContain("/api/connectors/discover");
  await shot("connections");
  expect(
    await page.evaluate(
      (value) =>
        [
          document.body.innerText,
          JSON.stringify(localStorage),
          JSON.stringify(sessionStorage),
          location.href,
        ].some((s) => s.includes(value)),
      state.token,
    ),
  ).toBe(false);
  state.isAdmin = false;
  await page.reload();
  await expect(button("Connecter")).toBeVisible();
  await expect(button("Importer un serveur MCP")).toHaveCount(0);
});

test("mobile personal accounts are shown only on request", async (t) => {
  const { page, state, button, shot } = await fixture(t, true);
  const connectors = state.connectors;
  state.connectors = [];
  await page.goto("/connections?personal=crispy%401#comptes");
  await expect(page.getByText(/Aucun compte à connecter/)).toBeVisible();
  state.connectors = connectors;
  await button("Actualiser").tap();
  await expect(button("Connecter")).toBeVisible();
  await shot("connections");
  await expect(button("Importer un serveur MCP")).toHaveCount(0);
  await button("Connecter").tap();
  await expect(page.getByLabel("Jeton personnel")).toBeVisible();
  expect(state.requests).not.toContain("/api/connectors/discover");
});
