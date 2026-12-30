import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium, expect } from "@playwright/test";
import { compose } from "../../apps/server/src/composition/app.js";
import { configuration } from "../../apps/server/src/composition/config.js";
import { cluster } from "../data/cluster.js";
import { random } from "../tenant-runtime/fixture.js";

const encode = (input: unknown) => Buffer.from(typeof input === "string" ? input : JSON.stringify(input)).toString("base64");

test("organization Stripe + app Slack and public values from Studio to an isolated preview and a live dashboard", async t => {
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
  const replacement = "xoxb-" + random();
  const calls: string[] = [];
  const notifications: object[] = [];
  const config = configuration({ PUBLIC_ORIGIN: origin, MILK_SECRET: random(), MILK_BOOTSTRAP_TOKEN: bootstrap,
    DATABASE_URL: databaseUrl, PORT: String(info.port) });
  process.env.MILK_DOMAINS_ENABLED = "true";
  process.env.MILK_DOMAIN_TARGET = "ingress.example.org";
  const app = compose(config, pool, api, undefined, {
    async externalApi(definition, action, key, input) {
      calls.push(action.path);
      if (definition.origin === "https://api.stripe.com") {
        assert.ok(key === stripe);
        return { object: "balance", available: [{ amount: 9900, currency: "eur" }] };
      }
      assert.equal(definition.origin, "https://slack.com");
      if (key === replacement && action.path === "/api/auth.test") {
        return { ok: true, bot_id: "B5678", team_id: "T5678" };
      }
      assert.ok(key === slack);
      if (action.path === "/api/auth.test") return { ok: true, bot_id: "B1234", team_id: "T1234" };
      assert.equal(action.path, "/api/chat.postMessage");
      notifications.push(input);
      return { ok: true, channel: input.channel, ts: "1000.000100" };
    },
  });
  server.on("request", getRequestListener(app.fetch));
  const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: origin, viewport: { width: 1360, height: 900 }, locale: "fr-FR", timezoneId: "Europe/Paris" });
  page.setDefaultTimeout(7500);
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", event => { if (event.text().includes("regular expression")) errors.push(event.text()); });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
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
  async function saveSecret(name: string, value: string, scope: string) {
    await button("Ajouter un secret").click();
    if (scope) await expect(modal).toContainText("Application · /" + scope);
    else await expect(modal.getByLabel("Disponible pour")).toHaveValue("");
    await modal.getByLabel("Nom du secret").fill(name);
    await shot(scope ? "secret-mobile" : "secret-team");
    await modal.getByLabel("Valeur du secret").fill(value);
    await button("Enregistrer le secret").click();
    await expect(page.getByText(name + " enregistré", { exact: false })).toBeVisible();
    await expect(page.getByText(name, { exact: true })).toBeVisible();
    assert.ok(!(await page.content()).includes(value));
  }
  async function useSecret(name: string) {
    await modal.getByLabel("Utiliser un secret enregistré").selectOption({ label: name });
  }
  await page.goto("/variables");
  await saveSecret("STRIPE_KEY", stripe, "");
  await page.getByRole("link", { name: "Connexions", exact: true }).click();
  await button("Ajouter une connexion").click();
  await expect(modal.getByLabel("Disponible pour")).toHaveValue("");
  await shot("catalog-picker");
  await modal.getByRole("button", { name: /Stripe/ }).click();
  await expect(modal.getByLabel(/Consulter le solde/)).toBeChecked();
  await expect(modal.getByLabel(/Lister les virements/)).not.toBeChecked();
  await shot("catalog-stripe");
  await useSecret("STRIPE_KEY · Organisation");
  await button("Vérifier et connecter").click();
  await expect(page.getByText(/Connexion ajoutée/)).toBeVisible();
  assert.deepEqual(calls, ["/v1/balance"]);
  await page.goto("/");
  await expect(button("Décrire mon application")).toHaveCount(0);
  await page.goto("/connections#api");
  await page.getByText("Utiliser ces actions dans le SDK", { exact: false }).click();
  await expect(page.locator(".api-reference")).toContainText("stripe_solde");
  assert.ok(!(await page.locator(".api-reference").innerText()).includes(stripe));
  await shot("catalog-actions");
  const manifest = { app: "finance", name: "Trésorerie", frontend: "web", services: { api: ["stripe_solde", "slack_alerte"], database: { schema: "milk/schema.yaml" } } };
  const html = `<!doctype html><meta charset="utf-8"><script src="/sdk.js"></script><h1>Chargement</h1>
    <button disabled>Partager</button><output></output><script type="module">
    try {
      const title = await milk.env.get("SITE_TITLE");
      const data = await milk.api.call("stripe_solde");
      document.querySelector("h1").textContent = title + " · " + data.available[0].amount / 100;
      const button = document.querySelector("button");
      button.disabled = false;
      button.onclick = async () => {
        const receipt = await milk.api.call("slack_alerte", { text: "Rapport prêt" });
        document.querySelector("output").textContent = receipt.simulated ? "Simulation" : "Envoyé";
      };
    } catch (e) { document.querySelector("h1").textContent = e.code; }
    </script>`;
  const proposal = { manifest, mode: "draft", source: {
    "milk.yaml": encode(manifest), "web/index.html": encode(html),
    "milk/schema.yaml": encode({ tables: { balances: { visibility: "report", columns: { minor: "number", currency: "text" } } } }),
    "milk/fixtures.json": encode({ $api: { stripe_solde: { available: [{ amount: 200 }] }, slack_alerte: { sent: true, simulated: true } } }),
  }, assets: { "index.html": encode(html) } };
  const draft = await post("deploy", proposal);
  await page.goto("/studio/finance#variables");
  await button("Ajouter une variable").click();
  await modal.getByLabel("Nom", { exact: true }).fill("site_title");
  await modal.getByLabel("Valeur en production").fill("Trésorerie");
  await modal.getByLabel("Valeur en aperçu").fill("Démo");
  await shot("public-variable");
  await button("Enregistrer la variable").click();
  const notice = page.getByText(/SITE_TITLE enregistrée/);
  await expect(notice).toBeVisible();
  const skip = page.getByRole("link", { name: "Aller au contenu" });
  await skip.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("main#content")).toBeFocused();
  assert.equal(new URL(page.url()).hash, "#variables");
  await expect(notice).toBeVisible();
  // A non-section fragment should leave the selected tab and notice intact.
  await page.goto("/studio/finance#content");
  await expect(page.getByRole("button", { name: "Variables et secrets", pressed: true })).toBeVisible();
  await expect(notice).toBeVisible();
  await page.goto("/studio/finance#variables");
  await page.setViewportSize({ width: 360, height: 800 });
  await saveSecret("SLACK_BOT", slack, "finance");
  await page.getByLabel("Section du Studio").selectOption("Connexions");
  await button("Ajouter une connexion").click();
  await expect(modal.getByLabel("Disponible pour")).toHaveValue("finance");
  await shot("catalog-picker-mobile");
  await modal.getByRole("button", { name: /Slack/ }).click();
  await modal.getByLabel("Identifiant du canal").fill("C000000001");
  await shot("catalog-slack-mobile");
  await useSecret("SLACK_BOT · Cette app");
  await button("Vérifier et connecter").click();
  await expect(page.getByText(/Clé enregistrée/)).toBeVisible();
  await expect(page.getByText("À publier", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Révision de travail")).toHaveValue(draft.revisionId);
  await shot("app-variables-mobile");
  assert.ok(await page.locator(".api-project h2").evaluate(el => el.getBoundingClientRect().top + scrollY <= 270));
  await page.setViewportSize({ width: 1360, height: 900 });
  await shot("app-variables");
  await page.goto(draft.url);
  const frame = page.frameLocator("iframe");
  await expect(frame.locator("h1")).toHaveText("Démo · 2");
  await frame.getByRole("button").click();
  await expect(frame.locator("output")).toHaveText("Simulation");
  assert.deepEqual(calls, ["/v1/balance", "/api/auth.test"]);
  await page.goto("/connections#api");
  await expect(button("Examiner")).toBeVisible();
  await shot("catalog-approval");
  await page.goto("/studio/finance?revision=" + draft.revisionId);
  await expect(page.getByText("Appel SDK réussi", { exact: false })).toBeVisible();
  await expect(page.getByText("Publication bloquée", { exact: true })).toBeVisible();
  await button("Publier").click();
  await expect(modal.getByRole("button", { name: "Publier", exact: true })).toBeDisabled();
  await shot("release-blocked");
  await modal.getByRole("link", { name: "Examiner la demande" }).click();
  await expect(modal).toContainText(draft.revisionId.slice(0, 8));
  await expect(modal.getByLabel(/Consulter le solde/)).not.toBeChecked();
  await modal.getByLabel(/Consulter le solde/).check();
  await shot("catalog-grant");
  await button("Enregistrer les accès").click();
  await expect(page.getByText(/Accès mis à jour/)).toBeVisible();
  await page.getByRole("link", { name: "Revenir à la révision" }).click();
  await expect(page.getByLabel("Révision de travail")).toHaveValue(draft.revisionId);
  await expect(page.getByText("Publication possible", { exact: true })).toBeVisible();
  await shot("release-ready");
  await button("Publier").click();
  await modal.getByRole("button", { name: "Publier", exact: true }).click();
  await expect(page.getByText("Version 1 en ligne.")).toBeVisible();
  await page.goto("/apps/finance");
  await expect(frame.locator("h1")).toHaveText("Trésorerie · 99");
  await frame.getByRole("button").click();
  await expect(frame.locator("output")).toHaveText("Envoyé");
  assert.deepEqual(calls, ["/v1/balance", "/api/auth.test", "/v1/balance", "/api/chat.postMessage"]);
  assert.deepEqual(notifications, [{ channel: "C000000001", text: "Rapport prêt", mrkdwn: false, unfurl_links: false, unfurl_media: false, parse: "none" }]);
  const checkout = await (await page.request.get("/api/apps/finance/checkout")).text();
  const browserData = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.body.innerText]));
  assert.ok([stripe, slack].every(secret => !checkout.includes(secret) && !browserData.includes(secret)));
  // Removing a different proposal must not switch the revision under review.
  const a = await post("deploy", { ...proposal, version: 1 });
  const b = await post("deploy", { ...proposal, version: 1 });
  await page.goto("/studio/finance?revision=" + a.revisionId);
  async function discard(id: string) {
    await page.locator("article.sheet").filter({ hasText: id.slice(0, 8) })
      .getByRole("button", { name: "Écarter" }).click();
    await modal.getByRole("button", { name: "Écarter" }).click();
    await expect(page.locator("article.sheet").filter({ hasText: id.slice(0, 8) })).toHaveCount(0);
    await expect(page.getByText("Brouillon écarté.", { exact: true })).toBeVisible();
  }
  await discard(b.revisionId);
  assert.equal(new URL(page.url()).searchParams.get("revision"), a.revisionId);
  await expect(page.getByLabel("Révision de travail")).toHaveValue(a.revisionId);
  await discard(a.revisionId);
  assert.equal(new URL(page.url()).searchParams.has("revision"), false);
  await expect(page.getByText("Aucun aperçu en attente")).toBeVisible();

  // The job editor can use an approved read. No Stripe request while drafting.
  await button("Tâches").click();
  await button("Nouvelle tâche").click();
  await modal.getByLabel("Nom de la tâche").fill("matin");
  await modal.getByLabel("Table de destination").selectOption("balances");
  await modal.getByRole("combobox", { name: "Action" }).selectOption("stripe_balance");
  await expect(modal.getByLabel("Compte Stripe")).toHaveValue("stripe_solde");
  await expect(modal.getByLabel("Devise du relevé")).toHaveValue("EUR");
  await expect(modal.getByLabel("Colonne du montant")).toHaveValue("minor");
  await page.setViewportSize({ width: 360, height: 800 });
  await shot("balance-job-mobile");
  assert.ok(await modal.evaluate(e => e.scrollWidth <= e.clientWidth + 1));
  await modal.getByRole("button", { name: "Créer le brouillon" }).click();
  await page.setViewportSize({ width: 1360, height: 900 });
  await expect(page.getByText(/Solde Stripe · EUR via stripe_solde/).first()).toBeVisible();
  await button("Publier").click();
  await modal.getByLabel("Activer les nouvelles tâches", { exact: false }).uncheck();
  await modal.getByRole("button", { name: "Publier", exact: true }).click();
  await expect(page.getByText("Version 2 en ligne.")).toBeVisible();
  await button("Tâches").click();
  await expect(button("Activer")).toBeVisible();
  assert.equal(calls.length, 4);
  await button("Exécuter maintenant").click();
  await modal.getByRole("button", { name: "Exécuter maintenant" }).click();
  await expect(page.getByRole("status")).toHaveText("Exécution manuelle · matin · 1 ligne · La tâche reste en pause.");
  assert.equal(calls[4], "/v1/balance");
  const history = await (await page.request.get("/api/apps/finance/data/balances?limit=10")).json();
  assert.equal(history.total, 1);
  assert.deepEqual([history.rows[0].minor, history.rows[0].currency], [9900, "eur"]);
  await shot("balance-job");

  // A new Slack workspace needs explicit confirmation. The retry must send
  // the same replacement token, even when the previous key was a named one.
  await page.goto("/studio/finance#api");
  await page.locator(".api-account").filter({ hasText: "Slack" }).getByRole("button", { name: "Modifier" }).click();
  const token = modal.getByLabel("Jeton du bot Slack");
  await token.fill(replacement);
  await button("Enregistrer les modifications").click();
  const confirm = modal.getByLabel(/Je confirme le changement/);
  await expect(confirm).toBeVisible();
  assert.ok(await token.inputValue() === replacement);
  await confirm.check();
  await token.fill(slack);
  await expect(confirm).toHaveCount(0);
  await token.fill(replacement);
  await button("Enregistrer les modifications").click();
  await expect(confirm).toBeVisible();
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  await button("Enregistrer les modifications").click();
  await expect(page.getByText("Connexion mise à jour.", { exact: true })).toBeVisible();
  assert.deepEqual(calls.slice(5), ["/api/auth.test", "/api/auth.test", "/api/auth.test"]);
  await expect(page.locator("input[name=key]")).toHaveCount(0);
  assert.deepEqual(errors, []);
});
