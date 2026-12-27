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
  const page = await browser.newPage({
    baseURL, hasTouch: mobile, isMobile: mobile, locale: "fr-FR",
    viewport: mobile ? { width: 320, height: 720 } : { width: 1360, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  page.setDefaultTimeout(5000);
  const state = {
    signedIn: true, current: "default", role: "owner", emailed: false, mailFails: true,
    options: { signup: true, google: true, domains: true, email: true },
    organizations: [{ id: "default", name: "Atelier Indigo", isAdmin: true }],
    domains: [], audience: false, returns: [], googleUrl: "https://unknown.invalid/",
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
      case "GET /api/apps": return { apps: [] };
      case "GET /api/tokens": return { tokens: [] };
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
      case "GET /api/apps/signal":
        return {
          slug: "signal", name: "Signal", role: state.role, ownerName: user.name, updatedAt: now,
          description: "", favorite: false, version: 1, revisionId: "live", database: "disabled",
          tables: [], members: [{ ...user, role: "owner" }], connections: [], revisions: [
            { id: "live", createdAt: now, authorName: user.name, baseVersion: 0, preview: false, changes: [] },
          ],
        };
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
    if (state.signedIn && req.method() !== "GET" && req.headers()["x-milk-organization"] !== state.current)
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
    if (await brand.count()) expect((await brand.boundingBox()).height).toBeLessThan(45);
    const dir = process.env.CONTROL_SCREENSHOTS;
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await page.screenshot({ fullPage: !mobile || stage === "signup", path: resolve(dir, stage + (mobile ? "-touch" : "") + ".png") });
  }
  return { page, state, shot, button, click, fill, active };
}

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
});

test("an owner can release an inactive alias when only managed addresses are enabled", async t => {
  const { page, state, click, button } = await fixture(t, true);
  state.managedOnly = true;
  state.domains.push({ host: "signal.example.test" });
  await page.goto("/studio/signal");
  await click("Domaines");
  await expect(page.getByText("signal.example.test", { exact: true })).toBeVisible();
  await expect(button("Ajouter")).toHaveCount(0);
  await expect(button("Vérifier le DNS")).toHaveCount(0);
  await click("Supprimer");
  await page.getByRole("dialog").getByRole("button", { name: "Supprimer" }).tap();
  await expect(page.getByText(/réservation est inactive/)).toHaveCount(0);
  await expect(button("Copier l’adresse Milk")).toBeVisible();
});

test("a direct signup URL opens the organization form", async t => {
  const { page, state } = await fixture(t);
  state.signedIn = false;
  await page.goto("/register");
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
    await fill("Nom de l’organisation", "Éditions du matin");
    await click("Enregistrer");
    await active("Éditions du matin").click();
    await shot("organizations");
    await click("Atelier Indigo Administration");
    await expect(active("Atelier Indigo")).toBeVisible();
    await page.goto("/studio/signal");
    await click("Accès");
    const toggle = page.getByRole("switch");
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(page.getByText(/milk.auth.getUser/)).toBeVisible();
    await shot("access");
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await click("Domaines");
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
    await expect(button("Versions")).toBeVisible();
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
  await fill("Nom complet", user.name);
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
