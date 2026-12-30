import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { preview } from "vite";

const user = { id: "a", name: "Lou Bernard", email: "lou@example.test" };
const member = { id: "b", name: "Léa Martin", email: "lea@example.test" };
const now = "2026-03-06T09:30:00Z";
const revision = { createdAt: now, authorName: user.name, changes: [], preview: false };
const slug = "signal";
const path = "/api/apps/signal";
const recipe = { id: "crispy@1", name: "Crispy", tools: ["crispy_find_tenders"] };
const ok = { ok: true };

export async function fixture(t, mobile = false, history = false) {
  const server = await preview({
    configFile: false,
    build: { outDir: resolve("dist/web") },
    preview: { host: "127.0.0.1", port: 0 },
  });
  t.after(() => server.close());
  // Playwright normally disables Chromium’s back/forward cache.
  const browser = await chromium.launch(
    history ? { channel: "chromium", ignoreDefaultArgs: ["--disable-back-forward-cache"] } : {},
  );
  t.after(() => browser.close());
  const baseURL = server.resolvedUrls.local[0];
  const page = await browser.newPage({
    baseURL,
    locale: "fr-FR",
    hasTouch: mobile,
    isMobile: mobile,
    viewport: mobile ? { width: 390, height: 844 } : { width: 1360, height: 880 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => expect(errors).toEqual([]));

  const app = {
    slug,
    name: "Signal",
    role: "owner",
    ownerName: user.name,
    updatedAt: now,
    description: "Veille des appels d’offres de l’équipe.",
    favorite: false,
    version: 2,
    revisionId: "current",
    database: "ready",
    tables: ["notes", "pistes"],
    members: [{ ...user, role: "owner" }],
    revisions: [
      {
        ...revision,
        id: "proposal",
        baseVersion: 2,
        authorName: member.name,
        preview: true,
        changes: [
          "+ table notes personal",
          "+ column notes.texte text",
          "+ connector appels crispy@1 viewer crispy_find_tenders",
        ],
      },
      { ...revision, id: "current", baseVersion: 1 },
      { ...revision, id: "original", baseVersion: 0 },
    ],
    connections: [{ alias: "appels", connector: recipe.id, allow: recipe.tools, status: "disconnected" }],
  };
  const state = {
    user,
    isAdmin: true,
    app,
    connectors: [recipe],
    connections: [],
    requests: [],
    token: randomUUID(),
    frameURL: baseURL + "_milk/fixture/index.html",
    headers: [],
    runtime: [],
    fail: {},
    problems: [],
    frames: [],
    connected: false,
  };
  function respond(method, url, body) {
    if (state.fail[url]) return state.fail[url];
    if (method === "GET" && url.startsWith(path + "/review/")) {
      const id = url.split("/").at(-1);
      const item = app.revisions.find(r => r.id === id);
      if (!item) return 404;
      return {
        version: app.version, baseVersion: item.baseVersion, revisionId: id, changes: item.changes,
        state: item.preview ? "draft" : id === app.revisionId ? "live" : "history",
        diagnostics: [], codeValid: true, canPublish: true, canApprove: app.role === "owner",
        preview: { openedAt: null, readyAt: null, usedAt: null }, otherDrafts: 0,
        audience: 1, organization: false, email: "off", storage: "off", jobs: [], actions: [],
        schema: respond("GET", path + "/schema").schema, studioUrl: baseURL + "studio/signal",
        ...state.review,
      };
    }
    if (method === "POST" && url.startsWith(path + "/observation/")) return { ok: true };
    switch (method + " " + url) {
      case "GET /api/me":
        return { user: state.user, isAdmin: state.isAdmin };
      case "GET /api/organizations":
        return {
          current: "default",
          organizations: [{ id: "default", name: "Atelier", isAdmin: state.isAdmin }],
        };
      case "GET /api/options":
        return { signup: true, google: false, email: false, domains: false };
      case "GET /api/public/signal": return 404;
      case "GET /api/apps/signal/public-access":
        return { version: app.version, revisionId: app.revisionId, shareId: null, fields: {}, available: {} };
      case "GET " + path + "/guests":
        return { ready: false, guests: [] };
      case "GET " + path + "/audience":
        return { organization: false };
      case "GET /api/apps":
        return { apps: state.deleted ? [] : [app] };
      case "GET " + path:
        return app;
      case "GET /api/members":
        return {
          members: [
            { ...user, isAdmin: true, disabled: false },
            { ...member, isAdmin: false, disabled: false },
            { ...member, name: "Inactif", id: "disabled", isAdmin: false, disabled: true },
          ],
        };
      case "GET " + path + "/schema":
        return {
          revisionId: app.revisionId,
          version: app.version,
          schema: { tables: {
            notes: { visibility: "personal", columns: { texte: "text" } },
            pistes: { visibility: "team", columns: { nom: "text" } },
          } },
        };
      case "GET " + path + "/data/notes":
        return { rows: [{ id: "1", texte: "À relire" }] };
      case "GET " + path + "/data/pistes":
        return { rows: [] };
      case "PUT " + path + "/members/b":
        app.members.push({ ...member, role: body.role });
        return ok;
      case "DELETE " + path + "/members/b":
        app.members = app.members.filter((m) => m.id !== "b");
        return ok;
      case "POST " + path + "/transfer": {
        const owner = respond("GET", "/api/members").members.find((m) => m.id === body.userId && !m.disabled);
        if (!owner) return 404;
        state.owner = owner.id;
        app.ownerName = owner.name;
        delete app.ownerDisabled;
        if (owner.id === state.user.id) delete state.fail[path];
        if (state.fail[path] || app.role === "viewer") return ok;
        app.role = owner.id === state.user.id ? "owner" : "editor";
        return ok;
      }
      case "DELETE " + path:
        if (body.confirm !== slug) return 400;
        state.deleted = true;
        return ok;
      case "GET /api/admin/apps": {
        const { name, description, version, revisionId, updatedAt, ownerName, ownerDisabled } = app;
        const item = { slug, name, description, version, revisionId, updatedAt, ownerName };
        return { apps: [{ ...item, ...(ownerDisabled && { ownerDisabled }) }] };
      }
      case "GET " + path + "/checks":
        return { checks: state.checks ?? [] };
      case "GET " + path + "/problems":
        return { problems: state.problems };
      case "GET " + path + "/audit":
        return {
          events: [
            { id: "event", action: "promote", actorId: "a", createdAt: now, details: { version: 2 } },
            { id: "owner", action: "owner.transfer", actorId: "a", createdAt: now, details: { from: "b", to: "a" } },
          ],
        };
      case "POST /api/revisions/proposal/promote":
      case "POST /api/revisions/original/rollback": {
        if (body.version !== app.version) return 409;
        app.version++;
        app.revisionId = url.split("/")[3];
        app.revisions.find((r) => r.id === app.revisionId).preview = false;
        return {
          slug,
          revisionId: app.revisionId,
          version: app.version,
          url: baseURL + "apps/signal",
          preview: false,
          changes: [],
        };
      }
      case "GET /api/integrations":
        return { providers: [], projects: [], actions: [], ...(state.isAdmin && { management: { integrations: [], apps: [], secrets: [] } }) };
      case "GET /api/connectors":
        return { connectors: state.connectors };
      case "GET /api/buckets":
        return { buckets: [] };
      case "GET /api/senders":
        return { senders: [] };
      case "GET /api/connections":
        return { connections: state.connections };
      case "PUT /api/connections/crispy%401":
        state.connected =
          Object.keys(body).length === 1 &&
          body.credentials?.token === state.token &&
          Object.keys(body.credentials).length === 1;
        if (!state.connected) return 400;
        state.connections = [{ connector: recipe.id, updatedAt: now }];
        return ok;
      case "DELETE /api/connections/crispy%401":
        state.connections = [];
        return ok;
      case "POST /api/connectors/discover":
        return body.token === state.token
          ? { tools: ["search", "describe"].map((name) => ({ name, inputSchema: {} })) }
          : 400;
      case "POST /api/connectors": {
        if (body.token !== state.token) return 400;
        const { id, name, tools } = body;
        state.connectors.push({ id, name, tools });
        return { id, name, tools };
      }
      case "POST " + path + "/frame":
        state.frames.push(body);
        return { url: state.frameURL };
      case "POST " + path + "/runtime":
        state.runtime.push(body);
        return { id: body.request.id, ok: true, data: state.user };
      default:
        errors.push(method + " " + url);
        return 404;
    }
  }

  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url()).pathname;
    state.requests.push(url);
    if (url.endsWith("/frame") || url.endsWith("/runtime")) {
      const actor = req.headers()["x-milk-actor"];
      state.headers.push([req.headers()["x-milk-environment"], req.headers()["x-milk-version"], actor]);
      if (actor !== undefined && actor !== state.user?.id) {
        return route.fulfill({
          status: 409,
          json: { error: { code: "STALE_REVISION", message: "Rechargez." } },
        });
      }
    }
    const result = respond(req.method(), url, req.postDataJSON());
    if (typeof result === "number") {
      return route.fulfill({
        status: result,
        json: { error: { code: "FIXTURE", message: "diagnostic interne" } },
      });
    }
    return route.fulfill({ json: result });
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  async function shot(name) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const dir = process.env.STUDIO_SCREENSHOTS;
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: resolve(dir, name + (mobile ? "-mobile" : "") + ".png") });
  }
  return { page, state, button, shot, baseURL };
}
