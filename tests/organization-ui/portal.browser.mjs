// After npm run build: node --test tests/organization-ui/portal.browser.mjs
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { preview } from "vite";

const user = { id: "a", name: "Lou Martin", email: "lou@example.test" };
const now = new Date().toISOString();
const guest = "lea@example.test";
const ok = { ok: true };

async function fixture(t, mobile = false) {
  const server = await preview({
    configFile: false,
    build: { outDir: resolve("dist/web") },
    preview: { host: "127.0.0.1", port: 0 },
  });
  t.after(() => server.close());
  const baseURL = server.resolvedUrls.local[0];
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    baseURL, hasTouch: mobile, isMobile: mobile, locale: "fr-FR",
    viewport: mobile ? { width: 320, height: 720 } : { width: 1360, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const state = {
    signedIn: true, current: "default", role: "owner", emailed: false, mailFails: true,
    options: { signup: true, google: true, domains: true, email: true },
    organizations: [{ id: "default", name: "Atelier Indigo", isAdmin: true }],
    apps: [], tokens: [], domains: [], audience: false, returns: [], googleUrl: "https://unknown.invalid/",
    token: randomUUID() + "+/=", password: randomUUID(), requests: [], verify: false,
  };
  const selection = () => ({ current: state.current, organizations: state.organizations });
  const me = () => ({ user: state.signedIn ? user : null, isAdmin: state.signedIn &&
    state.organizations.find(org => org.id === state.current).isAdmin });
  const errors = [];
  page.on("pageerror", () => errors.push("uncaught error"));
  page.on("console", msg => {
    if (msg.text().includes(state.token) || msg.text().includes(state.password)) errors.push("secret in console");
  });
  t.after(() => expect(errors).toEqual([]));
  function respond(operation, body) {
    switch (operation) {
      case "GET /api/me": return me();
      case "GET /api/options": return state.options;
      case "GET /api/organizations": return state.destination && state.current !== state.destination
        ? { ...selection(), destination: state.destination } : selection();
      case "GET /api/apps": return { apps: state.apps };
      case "GET /api/connectors": return { connectors: [] };
      case "GET /api/connections": return { connections: [] };
      case "GET /api/buckets": return { buckets: [] };
      case "GET /api/integrations": return { providers: [], projects: [], actions: [] };
      case "GET /api/senders": return { senders: [] };
      case "GET /api/tokens": return state.expired ? 401 : { tokens: state.tokens };
      case "POST /api/tokens":
        state.tokens = [{ id: "cli", name: body.name, createdAt: now, expiresAt: now }];
        return { id: "cli", token: state.token, expiresAt: now };
      case "DELETE /api/tokens/cli":
        state.tokens = [];
        return ok;
      case "GET /api/members": return { members: [{ ...user, isAdmin: true, disabled: false }] };
      case "POST /api/organizations":
        state.current = "new";
        state.organizations.push({ id: state.current, name: body.name, isAdmin: true });
        return selection();
      case "PATCH /api/organizations/new":
        state.organizations[1].name = body.name;
        return selection();
      case "POST /api/organizations/default/switch":
        state.current = "default";
        return selection();
      case "POST /api/password/request": return body.email === user.email ? ok : 400;
      case "POST /api/password/reset":
        return body.token === state.token && body.newPassword === state.password ? ok : 400;
      case "GET /api/invites": return { invites: state.revoked ? [] :
        [{ id: "pending", email: guest, createdAt: now, expiresAt: now, sent: state.emailed }] };
      case "DELETE /api/invites/pending":
        state.revoked = true;
        return ok;
      case "POST /api/invites":
        return body.email === guest ? { token: state.token, expiresAt: now } : 400;
      case "POST /api/invites/email":
        if (body.email !== guest || body.token !== state.token || state.mailFails) return 503;
        state.emailed = true;
        return ok;
      case "POST /api/invites/accept":
        if (body.token !== state.token || !state.signedIn) return 403;
        state.current = "joined";
        state.organizations.push({ id: state.current, name: "Les voisins", isAdmin: false });
        return selection();
      case "POST /api/register":
        if (body.name !== user.name || body.organization !== "Les îles") return 400;
        state.organizations[0].name = body.organization;
        // Registration and login both establish a browser session.
      case "POST /api/login":
        if (body.email !== user.email || body.password !== state.password || "token" in body) return 400;
        state.signedIn = true;
        return me();
      case "POST /api/auth/google":
        if (body.returnTo === "/join" ? body.invitation !== state.token :
          Object.keys(body).join() !== "returnTo") return 400;
        state.returns.push(body.returnTo);
        return { url: state.googleUrl };
      case "GET /api/apps/signal/public-access":
        return { version: 1, revisionId: "live", shareId: null, fields: {}, available: {} };
      case "GET /api/public/signal": return 404;
      case "GET /api/apps/signal":
        return {
          slug: "signal", name: "Signal", role: state.role, ownerName: user.name, updatedAt: now,
          description: "", favorite: false, version: 1, revisionId: "live", database: "disabled",
          tables: [], members: [{ ...user, role: "owner" }], connections: [], revisions: [
            { id: "live", createdAt: now, authorName: user.name, baseVersion: 0, preview: false, changes: [] },
          ],
        };
      case "GET /api/domain-zones": return { admin: true, zones: [] };
      case "GET /api/apps/signal/checks": return { checks: [] };
      case "GET /api/apps/signal/problems": return { problems: [] };
      case "GET /api/apps/signal/guests": return { ready: false, guests: [] };
      case "GET /api/apps/signal/audience": return { organization: state.audience };
      case "PUT /api/apps/signal/audience":
        state.audience = body.organization;
        return { organization: state.audience };
      case "GET /api/apps/signal/domains": return state.managedOnly
        ? { domains: [], inactive: state.domains.map(row => row.host), managed: "signal.milk.example.test", allowCustom: false }
        : { domains: state.domains };
      case "POST /api/apps/signal/domains":
        if (body.host !== "signal.example.test") return 400;
        state.domains.push({ host: body.host, verified: false, challenge: "milk-example",
          target: "portail.example.test" });
        return state.domains[0];
      case "POST /api/apps/signal/domains/verify":
        if (state.domains[0].host !== body.host) return 400;
        state.domains[0].verified = state.verify;
        return state.domains[0];
      case "DELETE /api/apps/signal/domains":
        if (body.host !== state.domains[0].host) return 400;
        state.domains = [];
        return ok;
      default:
        errors.push(operation);
        return 404;
    }
  }
  await page.route("**/*", route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== new URL(baseURL).origin) {
      errors.push("off-origin request");
      return route.abort();
    }
    if (url.href.includes(encodeURIComponent(state.token)) || url.searchParams.has("token")) errors.push("token in URL");
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const op = req.method() + " " + url.pathname;
    state.requests.push(op);
    if (req.headers().authorization) errors.push("unexpected bearer");
    const selected = req.headers()["x-milk-organization"];
    if (state.otherTab && selected && selected !== state.current)
      return route.fulfill({ status: 403, json: { error: { code: "test", message: "test" } } });
    if (state.signedIn && req.method() !== "GET" && selected !== state.current)
      errors.push("wrong selection " + op);
    const result = respond(op, req.postDataJSON());
    return typeof result === "number"
      ? route.fulfill({ status: result, json: { error: { code: "test", message: "test" } } })
      : route.fulfill({ json: result });
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const click = name => mobile ? button(name).tap() : button(name).click();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const active = name => button("Organisation active · " + name);
  async function shot(stage) {
    expect(await page.evaluate(() => [document.documentElement, ...document.querySelectorAll("dialog")]
      .every(el => el.scrollWidth <= el.clientWidth))).toBe(true);
    const brand = page.locator(".top .brand");
    if (await brand.count()) {
      const box = await brand.boundingBox();
      expect(box.height).toBeLessThan(45);
      const switcher = page.locator(".top .organization");
      const end = await brand.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().right;
      });
      if (await switcher.count()) expect(end).toBeLessThanOrEqual((await switcher.boundingBox()).x);
    }
    const dir = process.env.CONTROL_SCREENSHOTS;
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await page.screenshot({ fullPage: !mobile || stage === "signup", path: resolve(dir, stage + (mobile ? "-touch" : "") + ".png") });
  }
  return { page, state, shot, button, click, fill, active };
}

const catalog = Array.from({ length: 34 }, (_, i) => ({
  slug: i === 30 ? "signal" : "app-" + i, name: i === 30 ? "Zone Signal" : "Application " + i,
  description: "", ownerName: i % 2 ? "Émile Laurent" : user.name, role: "owner", version: 1,
  revisionId: "live", updatedAt: now, favorite: false,
}));

test("pages change in place and Back restores the search, the position and focus", async t => {
  const { page, state, button } = await fixture(t);
  state.apps = catalog;
  const link = name => page.getByRole("link", { name, exact: true });
  const cards = page.getByRole("article");
  await page.goto("/");
  await expect(cards).toHaveCount(34);
  await page.evaluate(() => { window.sameDocument = true; });
  const before = state.requests.length;
  await link("Connexions").click();
  await expect(page.getByRole("heading", { name: "Connexions" })).toBeVisible();
  await expect(page).toHaveTitle("Connexions · Milk");
  await expect(page.locator("#content")).toBeFocused();
  await expect(link("Connexions")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Services de l’organisation" })).toBeVisible();
  await expect.poll(() => state.requests.slice(before).toSorted()).toEqual(["GET /api/connections", "GET /api/integrations"]);
  await page.goBack();
  await expect(cards).toHaveCount(34);
  const search = page.getByLabel("Rechercher une application");
  await search.fill("signal zone");
  await expect(cards).toHaveCount(1);
  await link("Réglages de Zone Signal · Gérer").click();
  await expect(button("Versions")).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue("signal zone");
  await expect(cards).toHaveCount(1);
  await search.fill("");
  await expect(cards).toHaveCount(34);
  await link("Réglages de Zone Signal · Gérer").scrollIntoViewIfNeeded();
  const position = await page.evaluate(() => scrollY);
  expect(position).toBeGreaterThan(1000);
  await link("Réglages de Zone Signal · Gérer").click();
  await expect(button("Versions")).toBeInViewport();
  await page.goBack();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(position);
  expect(await page.evaluate(() => window.sameDocument)).toBe(true);
});

test("a tab left on another organization explains itself before anything changes", async t => {
  const { page, state, click, fill, active } = await fixture(t);
  state.organizations.push({ id: "new", name: "Les îles", isAdmin: true });
  await page.goto("/tokens");
  await expect(page.getByText(/pas encore de jeton/)).toBeVisible();
  state.current = "new";
  state.otherTab = true;
  await click("Nouveau jeton");
  await fill("Nom du jeton", "Portable");
  await click("Créer le jeton");
  const dialog = page.getByRole("dialog", { name: "Organisation changée" });
  await expect(dialog).toContainText("Un autre onglet a ouvert Les îles");
  expect(state.tokens).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await click("Revenir à Atelier Indigo");
  await expect(active("Atelier Indigo")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.current).toBe("default");
  await expect(page.getByText(/pas encore de jeton/)).toBeVisible();
  state.current = "new";
  await page.getByRole("link", { name: "Équipe", exact: true }).click();
  await click("Continuer dans Les îles");
  await expect(active("Les îles")).toBeVisible();
  await expect(page.getByText(user.email)).toBeVisible();
});

for (const mobile of [false, true]) {
  test(`the new CLI token is copyable until leaving, without exposing it in commands or storage at ${mobile ? 320 : 1360}px`, async t => {
    const { page, state, shot, button, click, fill } = await fixture(t, mobile);
    const copied = async name => {
      await click("Copier " + name);
      await expect(page.locator(".copy").filter({ has: button("Copier " + name) }).getByRole("status")).toHaveText("Copié");
      return page.evaluate(() => navigator.clipboard.readText());
    };
    await page.goto("/tokens");
    const site = new URL(page.url()).origin;
    await expect(page.getByText(/pas encore de jeton/)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Installer la CLI" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Développer avec un agent" })).toBeVisible();
    await click("Nouveau jeton");
    await expect(page.getByLabel("Nom du jeton")).toBeFocused();
    await page.keyboard.type("Portable");
    await page.keyboard.press("Enter");
    await expect(button("Copier le jeton")).toBeFocused();
    await click("Terminé");
    const kept = await page.evaluate(() => [document.documentElement.outerHTML, JSON.stringify(history.state),
      ...Object.values(localStorage), ...Object.values(sessionStorage)].join());
    expect(kept.includes(state.token)).toBe(false);
    expect(await copied("le jeton pour la CLI") === state.token).toBe(true);
    await shot("connect-cli");
    expect(await copied("l’installation de la CLI")).toBe("npm install -g " + site + "/downloads/milk-cli.tgz");
    expect(await copied("l’envoi du brouillon")).toBe("milk deploy --draft --json");
    expect(await copied("la connexion de la CLI")).toBe("milk login " + site);
    expect(await copied("l’adresse MCP de Milk")).toBe(site + "/mcp");
    await page.getByText("Installer le plugin privé pour Codex").click();
    expect(await copied("le plugin Milk pour Codex")).toBe(
      "milk skills --codex .milk/codex --origin " + site + "\ncodex plugin marketplace add .milk/codex\ncodex plugin add milk@milk-local");
    expect(await copied("les guides du projet")).toBe("milk skills --project codex");
    await page.getByText("Utiliser les guides avec un autre client").click();
    expect(await copied("le catalogue de composants")).toBe("milk blocks --json");
    await page.getByRole("link", { name: "Applications", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Votre première application" })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Installer la CLI" })).toBeVisible();
    await expect(button("Copier le jeton pour la CLI")).toHaveCount(0);
    await click("Révoquer");
    await expect(button("Annuler")).toBeFocused();
    await page.getByRole("dialog").getByRole("button", { name: "Révoquer" }).click();
    await expect(page.getByText("Le jeton « Portable » est révoqué.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Jetons actifs" })).toBeFocused();
  });
}

test("an expired session says so and returns to the same page", async t => {
  const { page, state, button, click, fill } = await fixture(t);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Votre première application" })).toBeVisible();
  state.expired = true;
  state.signedIn = false;
  await page.getByRole("button", { name: /^Compte de/ }).click();
  await page.getByRole("link", { name: "Jetons CLI", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Votre session a expiré");
  state.expired = false;
  await fill("Adresse e-mail", user.email);
  await fill("Mot de passe", state.password);
  await click("Se connecter");
  await expect(button("Nouveau jeton")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/tokens");
});

test("impatient clicks create one organization", async t => {
  const { page, state, click, fill, active } = await fixture(t);
  await page.goto("/");
  await active("Atelier Indigo").click();
  await click("Créer une organisation");
  await fill("Nom de l’organisation", "Les îles");
  // Keep the next document waiting while someone goes on clicking.
  await page.route(url => url.pathname === "/", async route => {
    await new Promise(resolve => setTimeout(resolve, 400));
    return route.continue();
  });
  await page.evaluate(() => setInterval(() => document.querySelector("dialog .primary")?.click(), 20));
  await expect(active("Les îles")).toBeVisible();
  expect(state.requests.filter(op => op === "POST /api/organizations")).toHaveLength(1);
});

test("a link to a different organization waits for confirmation and keeps the requested app", async t => {
  const { page, state, click, active } = await fixture(t, true);
  state.organizations.push({ id: "new", name: "Les îles", isAdmin: false });
  state.current = "new";
  state.destination = "default";
  await page.goto("/studio/signal");
  await expect(page.getByRole("heading", { name: "Changer d’organisation ?" })).toBeVisible();
  expect(state.current).toBe("new");
  expect(state.requests).not.toContain("GET /api/apps/signal");
  await click("Ouvrir dans Atelier Indigo");
  await expect(active("Atelier Indigo")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/studio/signal");
  expect(state.current).toBe("default");
});

test("password recovery and invitation revocation on a narrow phone", async t => {
  const { page, state, shot, click, fill } = await fixture(t, true);
  await page.goto("/members");
  await click("Invitations");
  await expect(page.getByText(guest)).toBeVisible();
  await shot("pending-invites");
  await click("Révoquer");
  await page.getByRole("dialog").getByRole("button", { name: "Révoquer" }).tap();
  await expect(page.getByText("Aucune invitation en attente.")).toBeVisible();
  state.signedIn = false;
  await page.goto("/login");
  await click("Mot de passe oublié ?");
  await fill("Adresse e-mail de votre compte", user.email);
  await click("Recevoir un lien");
  await expect(page.getByRole("status")).toContainText("15 minutes");
  await page.goto("/reset#token=" + encodeURIComponent(state.token));
  const field = page.locator("input[name=newPassword]");
  await expect(field).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  await shot("reset");
  await field.fill(state.password);
  await click("Enregistrer mon mot de passe");
  await expect(page.getByRole("status")).toContainText("a été modifié");
  expect(state.signedIn).toBe(false);
  await page.goto("/reset#token=expired");
  await field.fill(state.password);
  await click("Enregistrer mon mot de passe");
  await expect(page.getByRole("alert")).toContainText("expiré");
  await click("Demander un nouveau lien");
  await fill("Adresse e-mail de votre compte", user.email);
  await click("Recevoir un lien");
  await expect(page.getByRole("status")).toContainText("15 minutes");
});

test("an owner can release an inactive alias when only managed addresses are enabled", async t => {
  const { page, state, click, button } = await fixture(t, true);
  state.managedOnly = true;
  state.domains.push({ host: "signal.example.test" });
  await page.goto("/studio/signal");
  await page.getByLabel("Section du Studio").selectOption("Domaines");
  await expect(page.getByText("signal.example.test", { exact: true })).toBeVisible();
  await expect(button("Ajouter")).toHaveCount(0);
  await expect(button("Vérifier le DNS")).toHaveCount(0);
  await click("Supprimer");
  await page.getByRole("dialog").getByRole("button", { name: "Supprimer" }).tap();
  await expect(page.getByText(/réservation est inactive/)).toHaveCount(0);
  await expect(button("Copier l’adresse Milk")).toBeVisible();
});

test("a direct signup URL opens the organization form", async t => {
  const { page, state, click } = await fixture(t);
  state.signedIn = false;
  await page.goto("/register");
  await expect(page.getByLabel("Nom de l’organisation")).toBeVisible();
  await expect(page).toHaveTitle("Créer mon organisation · Milk");
  await click("J’ai déjà un compte Milk");
  await expect(page).toHaveURL(/\/login$/);
  await page.goBack();
  await expect(page.getByLabel("Nom de l’organisation")).toBeVisible();
});

for (const mobile of [false, true]) {
  test(`organizations, email, existing account invitation, Studio and DNS at ${mobile ? 320 : 1360}px`, async t => {
    const { page, state, shot, button, click, fill, active } = await fixture(t, mobile);
    await page.goto("/tokens");
    await expect(page.getByText(/restent liés/)).toContainText("Atelier Indigo");
    await active("Atelier Indigo").click();
    await click("Créer une organisation");
    await fill("Nom de l’organisation", "Collectif Lumière");
    await click("Créer et ouvrir");
    await active("Collectif Lumière").click();
    await click("Renommer Collectif Lumière");
    await fill("Nom de l’organisation", "Éditions du matin et des sciences sociales");
    await click("Enregistrer");
    await active("Éditions du matin et des sciences sociales").click();
    await shot("organizations");
    await click("Atelier Indigo Administration");
    await expect(active("Atelier Indigo")).toBeVisible();
    await page.goto("/studio/signal");
    const section = page.getByLabel("Section du Studio");
    const choose = name => mobile ? section.selectOption(name) : click(name);
    await choose("Accès");
    const audience = page.getByRole("dialog");
    await click("Ouvrir à l’organisation");
    await expect(audience).toContainText("Chaque membre actuel ou futur");
    expect(state.audience).toBe(false);
    await audience.getByRole("button", { name: "Ouvrir à l’organisation" }).click();
    await expect(button("Retirer l’accès collectif")).toBeVisible();
    expect(state.audience).toBe(true);
    await page.getByText("Identifier une personne dans le code").click();
    await expect(page.getByText(/milk.auth.getUser/)).toBeVisible();
    await shot("access");
    await click("Retirer l’accès collectif");
    await expect(audience).toContainText("Les rôles individuels");
    await audience.getByRole("button", { name: "Retirer l’accès collectif" }).click();
    await expect(button("Ouvrir à l’organisation")).toBeVisible();
    expect(state.audience).toBe(false);
    if (!mobile) await click("Avancé");
    await choose("Domaines");
    await expect(page.getByText(/Aucun domaine/)).toBeVisible();
    await fill("Sous-domaine", "https://bad.invalid/");
    await click("Ajouter");
    expect(state.requests).not.toContain("POST /api/apps/signal/domains");
    await fill("Sous-domaine", "Signal.Example.Test");
    await click("Ajouter");
    await click("Copier le nom TXT");
    await expect(page.getByText("Copié", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("_milk.signal.example.test");
    await click("Vérifier le DNS");
    await expect(page.getByText(/introuvables/)).toBeVisible();
    await shot("domains");
    state.verify = true;
    await click("Vérifier le DNS");
    await expect(page.getByText("Vérifié", { exact: true })).toBeVisible();
    await expect(page.locator('a[href*="signal.example.test"]')).toHaveCount(0);
    await click("Supprimer");
    await page.getByRole("dialog").getByRole("button", { name: "Supprimer" }).click();
    await expect(page.getByText(/Aucun domaine/)).toBeVisible();
    state.role = "editor";
    await page.reload();
    if (mobile) {
      await expect(section).toHaveValue("Versions");
      await expect(section.locator("option").filter({ hasText: /Accès|Domaines/ })).toHaveCount(0);
    } else await expect(button("Versions")).toBeVisible();
    await expect(button("Accès")).toHaveCount(0);
    await expect(button("Domaines")).toHaveCount(0);
    await page.goto("/members");
    await click("Inviter");
    await fill("Adresse e-mail", guest);
    await click("Créer le lien");
    await expect(button("Envoyer par e-mail")).toBeVisible();
    expect(state.requests).not.toContain("POST /api/invites/email");
    await click("Envoyer par e-mail");
    await expect(page.getByRole("alert")).toContainText("Copiez le lien");
    await click("Copier le lien d’invitation");
    await expect(page.getByText("Copié", { exact: true })).toBeVisible();
    const invite = await page.evaluate(() => navigator.clipboard.readText());
    state.mailFails = false;
    await click("Envoyer par e-mail");
    await expect(page.getByText(/Invitation envoyée/)).toBeVisible();
    expect(state.emailed).toBe(true);
    await click("Terminé");
    state.signedIn = false;
    await page.goto(invite);
    await click("J’ai déjà un compte Milk");
    expect(new URL(page.url()).hash === "").toBe(true);
    await fill("Adresse e-mail", user.email);
    await fill("Mot de passe", state.password);
    await click("Se connecter");
    await expect(button("Accepter l’invitation")).toBeVisible();
    await shot("accept");
    await click("Accepter l’invitation");
    await active("Les voisins").click();
    await expect(button("Renommer Les voisins")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Équipe" })).toHaveCount(0);
  });
}

test("signup, safe Google destination and one-time tab return", async t => {
  const { page, state, click, fill, active, shot, button } = await fixture(t, true);
  state.signedIn = false;
  await page.goto("/apps/signal/preview/r-1?next=https://unknown.invalid");
  await click("Continuer avec Google");
  await expect(page.getByRole("alert")).toBeVisible();
  expect(state.returns).toEqual(["/"]);
  await page.goto("/apps/signal?next=//unknown.invalid");
  await click("Continuer avec Google");
  await expect(page.getByRole("alert")).toBeVisible();
  expect(state.returns).toEqual(["/", "/apps/signal"]);
  await page.goto("/login");
  await click("Créer mon organisation");
  await shot("signup");
  await fill("Nom de l’organisation", "Les îles");
  await fill("Pseudo", user.name);
  await fill("Adresse e-mail", user.email);
  await fill("Mot de passe", state.password);
  await click("Créer mon organisation");
  await expect(active("Les îles")).toBeVisible();
  state.signedIn = false;
  state.googleUrl = "https://accounts.google.com/o/oauth2/v2/auth";
  await page.route("https://accounts.google.com/**", route => {
    state.signedIn = true;
    return route.fulfill({ status: 302, headers: { location: new URL("/join", page.url()).href } });
  });
  await page.goto("/join#token=" + encodeURIComponent(state.token));
  await click("Continuer avec Google");
  await expect(button("Accepter l’invitation")).toBeVisible();
  expect(state.returns).toEqual(["/", "/apps/signal", "/join"]);
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  await click("Accepter l’invitation");
  await expect(active("Les voisins")).toBeVisible();
});

test("Google restores a preview without launching production, and failed login keeps the invitation", async t => {
  const { page, state, click, button } = await fixture(t);
  state.signedIn = false;
  state.googleUrl = "https://accounts.google.com/o/oauth2/v2/auth";
  let callback = "/";
  await page.route("https://accounts.google.com/**", route => {
    state.signedIn = callback === "/";
    return route.fulfill({ status: 302, headers: { location: new URL(callback, page.url()).href } });
  });
  await page.goto("/apps/signal/preview/obsolete");
  await click("Continuer avec Google");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/apps\/signal\/preview\/obsolete$/);
  expect(state.requests).not.toContain("POST /api/apps/signal/frame");
  state.signedIn = false;
  callback = "/login?error=google";
  await page.goto("/join#token=" + encodeURIComponent(state.token));
  await click("Continuer avec Google");
  await expect(page.getByRole("alert")).toContainText("Google");
  expect(new URL(page.url()).pathname).toBe("/join");
  expect(new URL(page.url()).hash === "").toBe(true);
  await expect(button("J’ai déjà un compte Milk")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
});

test("organization failures distinguish access and rate limits and support retry", async t => {
  const { page, click, active } = await fixture(t);
  const route = "**/api/organizations";
  let status = 403;
  await page.route(route, r => r.fulfill({ status, json: { error: { code: "test", message: "test" } } }));
  await page.goto("/");
  await expect(page.getByText("Accès refusé ou ressource indisponible.")).toBeVisible();
  status = 429;
  await click("Réessayer");
  await expect(page.getByText("Trop de requêtes. Patientez un instant.")).toBeVisible();
  await page.unroute(route);
  await click("Réessayer");
  await expect(active("Atelier Indigo")).toBeVisible();
});

test("disabled options hide controls and avoid domain requests", async t => {
  const { page, state, button } = await fixture(t);
  state.options = { signup: false, google: false, email: false, domains: false };
  await page.goto("/studio/signal");
  await expect(button("Accès")).toBeVisible();
  await expect(button("Domaines")).toHaveCount(0);
  expect(state.requests).not.toContain("GET /api/apps/signal/domains");
  state.signedIn = false;
  await page.goto("/login");
  await expect(button("Se connecter")).toBeVisible();
  await expect(button("Continuer avec Google")).toHaveCount(0);
  await expect(button("Créer mon organisation")).toHaveCount(0);
});


test("a failed Google callback preserves only the chosen demo through a retry and opens its form once", async t => {
  const { page, state, click } = await fixture(t);
  state.signedIn = false;
  state.googleUrl = "https://accounts.google.com/o/oauth2/v2/auth";
  let retry = false;
  await page.route("https://accounts.google.com/**", route => {
    state.signedIn = retry;
    const target = new URL(retry ? "/" : "/login?error=google", page.url());
    return route.fulfill({ status: 302, headers: { location: target.href } });
  });
  await page.goto("/login?modele=stock&extra=test");
  await click("Continuer avec Google");
  await expect(page.getByRole("alert")).toContainText("Google");
  await expect(page).toHaveURL(/\/login\?modele=stock$/);
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  retry = true;
  await click("Continuer avec Google");
  await expect(page.getByLabel("Adresse de l’application")).toHaveValue(/^stock-/);
  expect(new URL(page.url()).search).toBe("");
  expect(state.returns).toEqual(["/", "/"]);
  expect(state.requests).not.toContain("POST /api/starters");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Partir d’un modèle" })).toBeVisible();
  await expect(page.getByLabel("Adresse de l’application")).toHaveCount(0);
});
