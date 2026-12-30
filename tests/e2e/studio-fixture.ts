import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium, expect, type Browser } from "@playwright/test";
import { compose } from "../../apps/server/src/composition/app.js";
import { configuration } from "../../apps/server/src/composition/config.js";
import {
  RevisionReviewSchema, type DatabaseSchema, type Manifest,
} from "../../packages/core/src/index.js";
import { cluster } from "../data/cluster.js";
import { random } from "../tenant-runtime/fixture.js";

export async function setupStudio(t: TestContext, providers: Parameters<typeof compose>[4] = {}) {
  // node:test runs after hooks in registration order. A last Studio save
  // can still be loading the new preview when the test returns. Close the
  // browser before cutting off its SDK requests or shutting down Postgres.
  let browser: Browser | undefined;
  t.after(() => browser?.close());
  const server = createServer();
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { owner: pool, api, databaseUrl } = await cluster(t);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const info = server.address();
  assert.ok(info && typeof info === "object");
  const origin = "http://localhost:" + info.port;
  const bootstrap = random();
  const config = configuration({ PUBLIC_ORIGIN: origin, MILK_SECRET: random(), MILK_BOOTSTRAP_TOKEN: bootstrap,
    DATABASE_URL: databaseUrl, PORT: String(info.port) });
  const app = compose(config, pool, api, undefined, providers);
  server.on("request", getRequestListener(app.fetch));
  browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
  const desktop = { width: 1360, height: 900 };
  const mobile = { width: 360, height: 800 };
  const page = await browser.newPage({ baseURL: origin, viewport: desktop, locale: "fr-FR", timezoneId: "Europe/Paris" });
  page.setDefaultTimeout(7500);
  const errors: string[] = [];
  const requests: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", request => { if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url()); });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const modal = page.getByRole("dialog");
  const field = (name: string) => name.startsWith("Nom de ") ? modal.getByLabel(name) :
    modal.getByRole("combobox", { name, exact: true });
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await modal.evaluateAll(list => list.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
    if (!process.env.CONTROL_SCREENSHOTS) return;
    await mkdir(process.env.CONTROL_SCREENSHOTS, { recursive: true, mode: 0o700 });
    await page.screenshot({ path: join(process.env.CONTROL_SCREENSHOTS, name + ".png"), animations: "disabled",
      fullPage: !(await modal.count()) });
  };
  async function post(path: string, data: object) {
    const response = await page.request.post("/api/" + path, { data, headers: { origin } });
    assert.equal(response.status(), 200, path);
    return response.json();
  }
  async function save(slug = "atelier") {
    const [result] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/api/apps/" + slug + "/drafts")),
      modal.getByRole("button", { name: "Créer le brouillon" }).click(),
    ]);
    assert.equal(result.status(), 200);
    const { revisionId } = await result.json();
    await expect(modal).toHaveCount(0);
    await expect(page.getByLabel("Révision de travail")).toHaveValue(revisionId);
    return String(revisionId);
  }
  async function review(revisionId: string, slug = "atelier") {
    const response = await page.request.get("/api/apps/" + slug + "/review/" + revisionId);
    assert.equal(response.status(), 200);
    return RevisionReviewSchema.parse(await response.json());
  }
  const password = random();
  await post("join", { token: bootstrap, name: "Camille", email: "camille@example.org", password });
  t.after(() => assert.deepEqual(errors, []));
  const encode = (input: unknown) => Buffer.from(JSON.stringify(input)).toString("base64");
  const html = Buffer.from("<!doctype html><html lang='fr'><title>Commandes</title><body>Commandes</body></html>").toString("base64");
  function deploy(slug: string, tables?: DatabaseSchema["tables"], exports?: NonNullable<Manifest["services"]>["exports"]) {
    const manifest = { app: slug, frontend: "web", ...(tables && { services: { database: { schema: "tables.yaml" }, exports } }) };
    return post("deploy", { manifest, source: {
      "milk.yaml": encode(manifest), "web/index.html": html, ...(tables && { "tables.yaml": encode({ tables }) }),
    }, assets: { "index.html": html } });
  }
  const result = modal.getByRole("status", { name: "Résultat de la simulation" });
  return { page, browser, pool, password, origin, modal, field, button, shot, save, post, review, deploy, desktop, mobile, requests, result };
}
