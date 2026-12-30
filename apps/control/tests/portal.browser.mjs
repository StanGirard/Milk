// Run from the repository root after building dist/web.
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { preview } from "vite";

const actor = { id: "a", name: "Alice Martin", email: "alice@example.test" };
const guest = { id: "b", name: "Léo Petit", email: "leo@example.test" };
const now = new Date().toISOString();
const expiresAt = new Date(Date.now() + 86400000).toISOString();

function fixtures(origin) {
  const apps = [
    ["point-du-matin", "Point du matin", "owner", "Alice Martin"],
    ["signal", "Signal", "editor", "Émile Laurent"],
    ["pistes", "Pistes", "viewer", "Lou Bernard"],
  ].map(([slug, name, role, ownerName], i) => ({
    slug,
    name,
    ownerName,
    role,
    version: i + 1,
    description: "",
    updatedAt: new Date(Date.parse(now) - (2 - i) * 86400000).toISOString(),
    revisionId: String(i),
    favorite: i === 0,
    ...(i === 1 && { draftCount: 1 }),
  }));
  const state = {
    apps,
    user: null,
    isAdmin: false,
    tokens: [],
    members: [
      { ...actor, isAdmin: true, disabled: false },
      { ...guest, isAdmin: false, disabled: false },
    ],
    invitation: "",
    password: randomUUID(),
    token: randomUUID(),
    unavailable: false,
    refuse: false,
  };
  const me = () => ({ user: state.user, isAdmin: state.isAdmin });
  const ok = { ok: true };
  function respond(operation, body, headers) {
    switch (operation) {
      case "GET /api/organizations":
      case "GET /api/options":
      case "GET /api/apps/signal/public-access":
      case "GET /api/apps/point-du-matin/audience":
        return 404; // v1 installation
      case "GET /api/me":
        return me();
      case "POST /api/login":
        if (body.email !== actor.email || body.password !== state.password) return 401;
        state.user = actor;
        state.isAdmin = true;
        return me();
      case "POST /api/logout":
        state.user = null;
        state.isAdmin = false;
        return ok;
      case "POST /api/join":
        if (
          !state.invitation ||
          body.token !== state.invitation ||
          body.email !== guest.email ||
          body.name !== guest.name ||
          body.password !== state.password
        )
          return 400;
        state.invitation = "";
        state.user = guest;
        return me();
      case "GET /api/apps":
        return state.expired ? 401 : state.unavailable ? 503 : { apps: state.apps };
      case "GET /api/apps/point-du-matin":
      case "GET /api/apps/pistes":
      case "GET /api/apps/signal": {
        const app = apps.find(item => operation === "GET /api/apps/" + item.slug);
        return {
          ...app, database: "disabled", connections: [], tables: [], members: [],
          revisions: app.role === "viewer" ? [] : [{
            id: "r-1", createdAt: now, authorName: actor.name,
            baseVersion: app.version, preview: true, changes: [],
          }],
        };
      }
      case "GET /api/apps/signal/checks":
        return { checks: [] };
      case "GET /api/apps/signal/problems":
        return { problems: [] };
      case "POST /api/apps/signal/observation/r-1":
        expect(["opened", "ready", "used"]).toContain(body.event);
        return ok;
      case "POST /api/apps/point-du-matin/frame":
      case "POST /api/apps/pistes/frame":
      case "POST /api/apps/signal/frame": {
        const app = apps.find(item => operation === "POST /api/apps/" + item.slug + "/frame");
        const preview = body.revisionId === "r-1";
        if (preview && app.role === "viewer") return 403;
        if (!preview && body.revisionId !== app.revisionId) return 409;
        if (headers["x-milk-version"] !== String(app.version) ||
            headers["x-milk-environment"] !== (preview ? "preview" : "production")) return 409;
        return { url: origin + "_milk/" + (preview ? "preview" : "live") + "/" + app.slug + ".html" };
      }
      case "GET /api/connectors":
        return { connectors: [{ id: "crispy@1", name: "Crispy", tools: ["crispy_find_tenders"] }] };
      case "GET /api/buckets":
        return { buckets: [] };
      case "GET /api/integrations":
        return { providers: [], projects: [], actions: [], ...(state.isAdmin && { management: { apps: [], integrations: [], secrets: [] } }) };
      case "GET /api/senders":
        return { senders: [] };
      case "GET /api/connections":
        return { connections: [] };
      case "PUT /api/apps/signal/favorite":
        if (state.refuse) return 403;
        apps[1].favorite = body.favorite;
        return ok;
      case "GET /api/members":
        return { members: state.members };
      case "PATCH /api/members/b":
        Object.assign(state.members[1], body);
        return ok;
      case "GET /api/admin/apps":
        return { apps: [{ ...apps[2], name: "Archives", slug: "archives" }] };
      case "GET /api/invites":
        return { invites: state.invitation
          ? [{ id: "i", email: guest.email, createdAt: now, expiresAt, sent: false }] : [] };
      case "POST /api/invites":
        if (body.email !== guest.email) return 400;
        state.invitation = randomUUID() + "+/=";
        return { token: state.invitation, expiresAt };
      case "GET /api/tokens":
        return { tokens: state.tokens };
      case "POST /api/tokens":
        state.tokens = [{ id: "one", name: body.name, createdAt: now, expiresAt }];
        return { token: state.token, id: "one", expiresAt };
      case "DELETE /api/tokens/one":
        state.tokens = [];
        return ok;
      default:
        throw new Error("Unexpected operation: " + operation);
    }
  }
  return { state, respond };
}

test("Control Center browser contract", async (t) => {
  const server = await preview({
    configFile: false,
    build: { outDir: resolve("dist/web") },
    preview: { host: "127.0.0.1", port: 0 },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const origin = server.resolvedUrls.local[0];
  const { state, respond } = fixtures(origin);
  const errors = [];
  const requests = [];
  async function openPage(mobile) {
    const page = await browser.newPage({
      baseURL: origin,
      locale: "fr-FR",
      viewport: mobile ? { width: 390, height: 844 } : { width: 1360, height: 880 },
      isMobile: mobile,
      hasTouch: mobile,
      permissions: ["clipboard-read", "clipboard-write"],
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/_milk/**", route => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: {
        "/_milk/live/point-du-matin.html": "Point du matin",
        "/_milk/live/pistes.html": "Pistes",
        "/_milk/preview/signal.html": "Aperçu Signal",
      }[new URL(route.request().url()).pathname],
    }));
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const operation = request.method() + " " + new URL(request.url()).pathname;
      requests.push(operation);
      const result = respond(operation, request.postDataJSON(), request.headers());
      return typeof result === "number"
        ? route.fulfill({ status: result, json: { error: { code: "fixture", message: "fixture" } } })
        : route.fulfill({ json: result });
    });
    return page;
  }
  let page = await openPage(false);
  const role = (kind, name) => page.getByRole(kind, { name, exact: true });
  const button = (name) => role("button", name);
  const link = (name) => role("link", name);
  const heading = (name) => role("heading", name);
  const field = (name) => page.getByLabel(name, { exact: true });
  const logout = async () => {
    await button("Compte de " + actor.name).click();
    await button("Se déconnecter").click();
    await expect(heading("Se connecter")).toBeVisible();
  };
  async function screenshot(name) {
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    if (process.env.CONTROL_SCREENSHOTS) {
      await mkdir(process.env.CONTROL_SCREENSHOTS, { recursive: true });
      await page.screenshot({
        path: resolve(process.env.CONTROL_SCREENSHOTS, name + ".png"),
        fullPage: page.viewportSize().width > 740,
      });
    }
  }

  await page.goto("/login");
  await expect(heading("Se connecter")).toBeVisible();
  await screenshot("login");
  await field("Adresse e-mail").fill(actor.email);
  await field("Mot de passe").fill(randomUUID());
  await button("Se connecter").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await field("Mot de passe").fill(state.password);
  await button("Se connecter").click();
  await expect(link("Signal")).toBeVisible();
  await expect(link("Réglages de Pistes")).toHaveCount(0);
  await screenshot("shelf");
  const sort = field("Trier les applications");
  const appNames = page.locator(".shelf .launch h2");
  await expect(button("Toutes")).toContainText("3");
  await expect(button("Brouillons")).toContainText("1");
  await expect(button("Épinglées")).toContainText("1");
  await sort.selectOption("name");
  await expect(appNames).toHaveText(["Pistes", "Point du matin", "Signal"]);
  await sort.selectOption("date");
  await expect(appNames).toHaveText(["Pistes", "Signal", "Point du matin"]);
  await button("Afficher en liste").click();
  await expect(page.locator(".shelf.list article")).toHaveCount(3);
  await screenshot("shelf-list");
  await button("Brouillons").click();
  await expect(link("1 brouillon")).toHaveAttribute("href", "/studio/signal");
  await expect(page.getByRole("article")).toHaveCount(1);
  await page.reload();
  await expect(button("Afficher en liste")).toHaveAttribute("aria-pressed", "true");
  await expect(sort).toHaveValue("date");
  await expect(link("Signal")).toBeVisible();
  await expect(link("Pistes")).toHaveCount(0);
  await button("Toutes").click();
  await sort.selectOption("pinned");
  await expect(appNames).toHaveText(["Point du matin", "Signal", "Pistes"]);
  await button("Afficher en grille").click();
  await button("Créer une application").click();
  // A v1 instance without organizations still gets the local CLI guide.
  await expect(button("Créer une app vierge")).toHaveCount(0);
  await expect(page.getByText("milk deploy --json", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button("Créer une application")).toBeFocused();
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot("shelf-dark");
  await page.emulateMedia({ colorScheme: "light" });

  const search = field("Rechercher une application");
  await page.keyboard.press("Control+k");
  await expect(search).toBeFocused();
  await search.fill("emile");
  await expect(page.getByRole("article")).toHaveCount(1);
  await search.fill("absent");
  await expect(heading("Aucun résultat")).toBeVisible();
  await search.press("Escape");
  await expect(page.getByRole("article")).toHaveCount(3);
  state.refuse = true;
  await button("Épingler Signal").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(button("Épingler Signal")).toHaveAttribute("aria-pressed", "false");
  state.refuse = false;
  await button("Épingler Signal").click();
  await expect(button("Désépingler Signal")).toBeVisible();
  await page.reload();
  await button("Épinglées").click();
  await expect(page.getByRole("article")).toHaveCount(2);
  await button("Désépingler Signal").click();
  await expect(page.getByRole("article")).toHaveCount(1);
  await search.fill("matin");
  await search.press("Enter");
  await page.waitForURL("**/apps/point-du-matin");
  await expect(page.frameLocator("iframe").locator("body")).toHaveText("Point du matin");
  await expect(page.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
  await expect(page.getByText("Données fictives")).toHaveCount(0);
  await link("Milk").click();
  await link("Pistes").click();
  await expect(page.frameLocator("iframe").locator("body")).toHaveText("Pistes");
  await expect(page.getByRole("banner")).toHaveCount(0);
  await expect(link("Réglages de Pistes")).toHaveCount(0);
  await link("Milk").click();
  await link("Réglages de Signal").click();
  await page.waitForURL("**/studio/signal");
  await expect(link("Voir l’aperçu")).toHaveAttribute("href", "/apps/signal/preview/r-1");
  await expect(button("Publier")).toHaveCount(0);
  await link("Connexions").click();
  await page.waitForURL("**/connections");
  await expect(heading("Services de l’organisation")).toBeVisible();
  await expect(heading("Crispy")).toHaveCount(0);
  expect(requests).toContain("GET /api/integrations");
  expect(requests).not.toContain("GET /api/connectors");
  expect(requests).toContain("GET /api/connections");
  await link("Équipe").click();
  await expect(button("Désactiver")).toBeVisible();
  await screenshot("members");
  await button("Désactiver").click();
  await button("Annuler").click();
  expect(requests).not.toContain("PATCH /api/members/b");
  await button("Désactiver").click();
  await page.getByRole("dialog").getByText("Désactiver", { exact: true }).click();
  await expect(button("Réactiver")).toBeVisible();
  await button("Réactiver").click();
  await page.getByRole("dialog").getByText("Réactiver", { exact: true }).click();
  await button("Nommer admin").click();
  await button("Accorder les droits").click();
  await expect(button("Retirer les droits admin")).toBeVisible();
  await button("Inventaire").click();
  await expect(page.getByText("Archives", { exact: true })).toBeVisible();
  await expect(link("Archives")).toHaveCount(0);

  await button("Compte de " + actor.name).click();
  await link("Jetons CLI").click();
  await button("Nouveau jeton").click();
  await field("Nom du jeton").fill("Portable");
  await button("Créer le jeton").click();
  await button("Copier le jeton").click();
  await expect(page.getByText("Copié", { exact: true })).toBeVisible();
  expect((await page.evaluate(() => navigator.clipboard.readText())) === state.token).toBe(true);
  await button("Terminé").click();
  await page.reload();
  await expect(page.getByText("Portable")).toBeVisible();
  expect((await page.locator("body").innerText()).includes(state.token)).toBe(false);
  await button("Révoquer").click();
  await page.getByRole("dialog").getByText("Révoquer", { exact: true }).click();
  await expect(page.getByText(/pas encore de jeton/)).toBeVisible();

  await page.close();
  page = await openPage(true);
  await page.goto("/tokens");
  await link("Applications").tap();
  await expect(link("Pistes")).toBeVisible();
  await screenshot("mobile");
  await button("Afficher en liste").tap();
  await expect(page.locator(".shelf.list article")).toHaveCount(3);
  await screenshot("mobile-list");
  await button("Afficher en grille").tap();
  await button("Épinglées").tap();
  await expect(page.getByRole("article")).toHaveCount(1);
  await link("Équipe").click();
  await expect(button("Désactiver")).toBeVisible();
  await screenshot("members-mobile");
  await button("Inviter").tap();
  await expect(field("Adresse e-mail")).toBeFocused();
  await field("Adresse e-mail").fill(guest.email.toUpperCase());
  await button("Créer le lien").click();
  await expect(page.getByRole("alert")).toHaveText(guest.name + " fait déjà partie de l’équipe.");
  expect(requests).not.toContain("POST /api/invites");
  await page.keyboard.press("Escape");
  state.members = state.members.slice(0, 1);
  await page.reload();
  await expect(page.getByText(actor.email)).toBeVisible();
  await button("Inviter").tap();
  await field("Adresse e-mail").fill(guest.email);
  await button("Créer le lien").click();
  await button("Copier le lien d’invitation").click();
  await expect(page.getByText("Copié", { exact: true })).toBeVisible();
  const invite = await page.evaluate(() => navigator.clipboard.readText());
  await button("Terminé").click();
  await logout();
  await screenshot("login-mobile");
  await page.goto("/join");
  await expect(page.getByText(/lien est incomplet/)).toBeVisible();
  await page.goto(invite);
  await expect(heading("Rejoindre Milk")).toBeVisible();
  await expect.poll(() => new URL(page.url()).hash === "").toBe(true);
  await screenshot("join-mobile");
  await field("Pseudo").fill(guest.name);
  await field("Adresse e-mail").fill(guest.email);
  await field("Mot de passe").fill(state.password);
  state.unavailable = true;
  await button("Créer mon compte").click();
  await expect(button("Réessayer")).toBeVisible();
  state.unavailable = false;
  state.apps = [];
  await button("Réessayer").click();
  await expect(heading("Votre première application")).toBeVisible();
  await screenshot("empty-mobile");
  await button("Copier la commande d’installation").click();
  await expect(page.getByText("Copié", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "npm install -g " + origin + "downloads/milk-cli.tgz",
  );
  await expect(link("Équipe")).toHaveCount(0);
  const before = requests.length;
  await page.goto("/members");
  await expect(heading("Page indisponible")).toBeVisible();
  expect(requests.slice(before)).toEqual(["GET /api/me", "GET /api/organizations"]);
  // Expired sessions must leave the workspace, even if /me previously succeeded.
  state.expired = true;
  await page.goto("/");
  await expect(heading("Se connecter")).toBeVisible();
  await expect(page.getByRole("navigation")).toHaveCount(0);
  state.user = null;
  state.expired = false;
  await page.goto("/tarifs");
  await expect(heading("Page introuvable")).toBeVisible();
  await expect(link("Aller à l’accueil")).toHaveAttribute("href", "/");
  await screenshot("lost-mobile");
  await page.goto("/apps/signal/preview/r-1");
  await field("Adresse e-mail").fill(actor.email);
  await field("Mot de passe").fill(state.password);
  await button("Se connecter").click();
  await expect(page).toHaveTitle("Signal · Milk");
  await expect(page).toHaveURL(/\/apps\/signal\/preview\/r-1$/);
  await expect(page.getByRole("banner")).toHaveCount(0);
  await expect(page.frameLocator("iframe").locator("body")).toHaveText("Aperçu Signal");
  await expect(page.getByText("Données fictives")).toBeVisible();
  await expect(page.getByText("Connexions de test uniquement")).toBeVisible();
  await button("Copier pour mon agent").click();
  const brief = await page.evaluate(() => navigator.clipboard.readText());
  expect(brief).toContain("/apps/signal/preview/r-1");
  expect(brief).toContain("basedOn=r-1");
  expect(brief).toContain("mode=draft");
  await expect(link("Réglages de l’application")).toHaveAttribute("href", "/studio/signal?revision=r-1");
  await screenshot("player-preview-mobile");

  await page.goto(invite);
  await expect(button("Se déconnecter")).toBeVisible();
  expect(new URL(page.url()).hash === "").toBe(true);
  await button("Se déconnecter").click();
  await field("Pseudo").fill(guest.name);
  await field("Adresse e-mail").fill(guest.email);
  await field("Mot de passe").fill(state.password);
  await button("Créer mon compte").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("navigation")).toHaveCount(0);
  expect(errors).toEqual([]);
});
