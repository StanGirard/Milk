import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium, expect, type APIResponse } from "@playwright/test";
import { compose } from "../../apps/server/src/composition/app.js";
import { configuration } from "../../apps/server/src/composition/config.js";
import { cluster } from "../data/cluster.js";
import { random } from "../tenant-runtime/fixture.js";

import { runDue } from "../../apps/server/src/jobs/runner.js";
import { serviceContext } from "../../apps/server/src/services/index.js";
import type { ExternalApi } from "../../apps/server/src/integrations/http.js";
import { stripePreset, type ApiCatalog } from "../../packages/core/src/index.js";

test("the treasury starter refreshes after a closed-browser run and posts only the reviewed balance", async t => {
  const { owner: pool, api, databaseUrl } = await cluster(t);
  const server = createServer().listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const info = server.address();
  assert.ok(info && typeof info === "object");
  const origin = "http://localhost:" + info.port;
  const bootstrap = random();
  const stripe = "rk_test_" + random();
  const slack = "xoxb-" + random();
  let amount = 742817;
  let reads = 0;
  let unavailable = false;
  const messages: string[] = [];
  const externalApi: ExternalApi = async (definition, action, key, input) => {
    if (definition.origin === stripePreset.origin) {
      assert.ok(key === stripe);
      assert.equal(action.path, "/v1/balance");
      reads++;
      if (unavailable) throw new Error("offline");
      return { object: "balance", available: [{ amount, currency: "eur" }] };
    }
    assert.ok(key === slack);
    if (action.path === "/api/auth.test") return { ok: true, bot_id: "B1234", team_id: "T1234" };
    assert.equal(action.path, "/api/chat.postMessage");
    assert.equal(input.channel, "C000000002");
    messages.push(String(input.text));
    return { ok: true, ts: "1000.000100", channel: input.channel };
  };
  const config = configuration({ PUBLIC_ORIGIN: origin, MILK_SECRET: random(), MILK_BOOTSTRAP_TOKEN: bootstrap,
    DATABASE_URL: databaseUrl, PORT: String(info.port) });
  const app = compose(config, pool, api, undefined, { externalApi });
  const ctx = serviceContext({ pool, secret: config.secret, externalApi });
  server.on("request", getRequestListener(app.fetch));
  const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: origin, viewport: { width: 1360, height: 900 }, locale: "fr-FR", timezoneId: "Europe/Paris" });
  page.setDefaultTimeout(7500);
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", event => { if (event.text().includes("regular expression")) errors.push(event.text()); });
  const modal = page.getByRole("dialog");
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
    const response = await page.request.post(origin + "/api/" + path, { data, headers: { origin } });
    assert.equal(response.status(), 200, path);
    return response.json();
  }
  await post("join", { token: bootstrap, name: "Camille", email: "camille@example.org", password: random() });
  await post("integrations", { label: "Stripe EUR", key: stripe, definition: { ...stripePreset,
    actions: [{ ...stripePreset.actions[0], name: "solde_europe" }] } });
  await post("integrations", { label: "Rapports", key: slack, definition: { kind: "slack",
    actions: [{ method: "SLACK", name: "partager_bilan", title: "Partager le bilan", channel: "C000000002" }] } });
  assert.equal(reads, 1);
  await page.goto("/");
  await page.getByRole("button", { name: /Trésorerie/ }).click();
  await page.getByLabel("Adresse de l’application").fill("tresorerie");
  await expect(page.getByLabel(/Relevé Stripe/)).toHaveValue("solde_europe");
  await page.getByLabel("Partager le bilan").selectOption("partager_bilan");
  await page.setViewportSize({ width: 360, height: 800 });
  const targets = await page.locator(".starter-form select").evaluateAll(items =>
    items.map(item => item.getBoundingClientRect().height));
  assert.equal(targets.length, 2);
  assert.ok(targets.every(height => height >= 44));
  await shot("finance-setup");
  await page.setViewportSize({ width: 1360, height: 900 });
  const created = page.waitForResponse(response => response.url().endsWith("/api/starters"));
  await page.getByRole("button", { name: "Créer le brouillon" }).click();
  const response = await created;
  assert.equal(response.status(), 200);
  await page.waitForURL("**/apps/tresorerie/preview/*");
  const revision = new URL(page.url()).pathname.split("/").at(-1);
  assert.ok(revision);
  const frame = page.frameLocator("iframe");
  await expect(frame.locator("#amount")).toHaveText("48 217,50 €");
  await expect(frame.locator("#preview")).toBeVisible();
  await frame.locator("#prepare").click();
  await frame.locator("#send").click();
  await expect(frame.locator("#feedback")).toContainText("Aucun message envoyé");
  await frame.locator("#close").click();
  await shot("finance-preview");
  assert.equal(messages.length, 0);
  assert.equal(reads, 1);
  const promote = "revisions/" + revision + "/promote";
  const refused = await page.request.post("/api/" + promote, { headers: { origin }, data: { version: 0 } });
  assert.equal(refused.status(), 409);
  const { management }: ApiCatalog = await (await page.request.get("/api/integrations")).json();
  assert.ok(management);
  assert.equal(management.integrations.length, 2);
  for (const service of management.integrations) {
    const { id, revision, definition } = service;
    const grant: APIResponse = await page.request.put("/api/integrations/" + id + "/apps/tresorerie", { headers: { origin },
      data: { revision, appId: management.apps[0].id, allow: [definition.actions[0].name] } });
    assert.equal(grant.status(), 200);
  }
  await post(promote, { version: 0 });
  await page.goto("/apps/tresorerie");
  await expect(frame.locator("#empty")).toBeVisible();
  await expect(frame.locator("#preview")).toBeHidden();
  await expect(frame.locator("#amount")).toHaveText("—");
  const job = "/api/apps/tresorerie/jobs/matin";
  const enabled = await page.request.patch(job, { headers: { origin }, data: { enabled: true, version: 1 } });
  assert.equal(enabled.status(), 200);
  await page.goto("about:blank");
  const next = async () => {
    await pool.query("update milk.jobs set next_run=now()-interval '10 seconds' where name='matin'");
    return runDue(pool, ctx);
  };
  assert.equal((await next())?.rows, 1);
  assert.equal(reads, 2);
  assert.equal(messages.length, 0);
  await page.goto("/apps/tresorerie");
  await expect(frame.locator("#amount")).toHaveText("7 428,17 €");
  await shot("finance-live");
  unavailable = true;
  assert.equal((await next())?.error, "JOB_PROVIDER");
  await page.reload();
  await expect(frame.locator("#amount")).toHaveText("7 428,17 €");
  unavailable = false;
  amount = 1180235;
  assert.equal((await next())?.rows, 1);
  await expect(frame.locator("#amount")).toHaveText("11 802,35 €", { timeout: 15000 });
  await frame.locator("#prepare").click();
  await expect(frame.locator("#instructions")).toContainText("partager_bilan");
  const text = await frame.locator("#message").inputValue();
  assert.match(text, /11.802,35/);
  assert.doesNotMatch(text, /Exemple/);
  assert.equal(messages.length, 0);
  await frame.locator("#send").click();
  await expect(frame.locator("#feedback")).toHaveText("Bilan envoyé sur Slack.");
  await expect(frame.locator("#send")).toBeDisabled();
  assert.deepEqual(messages, [text]);
  const source = await (await page.request.get("/api/apps/tresorerie/checkout")).text();
  assert.ok(!source.includes(slack) && !source.includes(stripe));
  assert.deepEqual(errors, []);
});
