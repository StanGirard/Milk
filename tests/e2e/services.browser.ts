import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium, expect } from "@playwright/test";
import { compose } from "../../apps/server/src/composition/app.js";
import { configuration } from "../../apps/server/src/composition/config.js";
import { cluster } from "../data/cluster.js";
import { project, random } from "../tenant-runtime/fixture.js";

const encode = (input: unknown) => Buffer.from(typeof input === "string" ? input : JSON.stringify(input)).toString("base64");

test("Studio connects providers and a wildcard domain, clones a version, schedules data and serves a real SDK", async t => {
  const { owner: pool, api, databaseUrl } = await cluster(t);
  const server = createServer().listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const info = server.address();
  assert.ok(info && typeof info === "object");
  const origin = "http://localhost:" + info.port;
  const bootstrap = random();
  const key = "re_" + random();
  const deliveries: string[] = [];
  const objects = new Map<string, Buffer>();
  let signIn: string | undefined;
  let report = "";
  const config = configuration({ PUBLIC_ORIGIN: origin, MILK_SECRET: random(), MILK_BOOTSTRAP_TOKEN: bootstrap,
    DATABASE_URL: databaseUrl, PORT: String(info.port) });
  process.env.MILK_DOMAINS_ENABLED = "true";
  process.env.MILK_DOMAIN_TARGET = "ingress.example.org";
  const app = compose(config, pool, api, {
    async resolveTxt() { return [[(await pool.query("select challenge from milk.domain_zones")).rows[0].challenge]]; },
    async resolveCname() { return ["ingress.example.org"]; },
  }, {
    async objects(_settings, _keys, prefix, file, method, content) {
      const key = prefix + "/" + file;
      if (method === "PUT") objects.set(key, content!);
      if (method === "GET") return objects.get(key)!;
      if (method === "DELETE") objects.delete(key);
      return Buffer.alloc(0);
    },
    resend: {
      async domains(input) {
        assert.equal(input, key);
        return { restricted: false, domains: [{ name: "unverified.example.org", verified: false }, { name: "example.org", verified: true }] };
      },
      async send(input, _id, from, mail) {
        assert.equal(input, key);
        assert.equal(from, "Rapports <bonjour@example.org>");
        deliveries.push(mail.to);
        if (mail.subject.startsWith("Comptoir ·")) report = mail.text;
        if (mail.to === "guest@example.org") signIn = mail.text.match(/http:\S+/)?.[0];
      },
    },
  });
  server.on("request", getRequestListener(app.fetch));
  const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: origin, viewport: { width: 1360, height: 900 }, locale: "fr-FR", timezoneId: "Europe/Paris" });
  page.setDefaultTimeout(7500);
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  const shot = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (!process.env.CONTROL_SCREENSHOTS) return;
    await mkdir(process.env.CONTROL_SCREENSHOTS, { recursive: true, mode: 0o700 });
    await page.screenshot({ path: join(process.env.CONTROL_SCREENSHOTS, name + ".png"), animations: "disabled", fullPage: true });
  };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const modal = page.getByRole("dialog");
  async function post(path: string, data: object) {
    const response = await page.request.post(origin + "/api/" + path, { data, headers: { origin } });
    assert.equal(response.status(), 200, path);
    return response.json();
  }
  await post("join", { token: bootstrap, name: "Camille", email: "camille@example.org", password: random() });
  // An administrator can prepare a root before there is an app to own.
  await page.goto("/connections");
  await page.getByRole("link", { name: "Domaines", exact: true }).click();
  const zone = page.getByLabel("Domaine racine ou zone dédiée");
  await zone.fill("https://outils.example.org/");
  assert.equal(await zone.evaluate(input => (input as HTMLInputElement).checkValidity()), false);
  await zone.fill("outils.example.org");
  await button("Connecter le domaine").click();
  await expect(page.getByText("_milk-zone.outils.example.org")).toBeVisible();
  await shot("team-zone");
  await page.setViewportSize({ width: 360, height: 800 });
  await shot("team-zone-mobile");
  await button("Vérifier le domaine").click();
  await expect(page.getByText("DNS vérifié", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1360, height: 900 });
  const manifest = { app: "studio", name: "Rapports", frontend: "web", services: { database: { schema: "schema.yaml" } } };
  const png = project("studio").assets["milk-cover.png"];
  const gallery = encode(await readFile("examples/registry/src/media-library.js", "utf8"));
  const styles = encode(await readFile("examples/registry/src/media-library.css", "utf8"));
  const html = `<!doctype html><meta charset="utf-8"><script src="/sdk.js"></script><link rel="stylesheet" href="./gallery.css"><main>Chargement</main>
    <script type="module">
    import {mediaLibrary} from "./gallery.js";
    try {
      const me = await milk.auth.getUser();
      const email = me.id.startsWith("guest_") ? null : await milk.email.send({to:me.email,subject:"Rapport",text:"Bonjour"});
      const bytes = Uint8Array.from(atob("${png}"), c=>c.charCodeAt(0));
      const photo = await milk.storage.upload(new Blob([bytes],{type:"image/png"}),"exemple.png");
      const image = new Image();
      image.src = await milk.storage.image(photo.id);
      await image.decode();
      const list = await milk.storage.list();
      document.body.append(mediaLibrary({label:"Photos", storage:milk.storage, allowDelete:true}));
      document.querySelector("main").textContent = (!email?"Invité "+me.name:email.simulated?"Simulation":"Envoyé")+" · "+list.length+" image";
    } catch (e) { document.querySelector("main").textContent = "Erreur "+e.code; }
    </script>`;
  await post("deploy", { manifest, source: {
    "milk.yaml": encode("# Garder cette ligne\n" + JSON.stringify(manifest)),
    "schema.yaml": encode({ tables: { history: { visibility: "team", columns: { day: "text" } } } }),
    "web/index.html": encode(html), "web/gallery.js": gallery, "web/gallery.css": styles,
  }, assets: { "index.html": encode(html), "gallery.js": gallery, "gallery.css": styles } });
  await page.goto("/studio/studio");
  await button("Services").click();
  await button("Configurer Resend").click();
  await modal.getByLabel("Clé API Resend").fill(key);
  await button("Vérifier la clé").click();
  await expect(modal.getByRole("combobox", { name: "Domaine", exact: true })).toHaveValue("example.org");
  await modal.getByLabel("Nom affiché").fill("Rapports");
  await button("Enregistrer et activer").click();
  await button("M’envoyer un test").click();
  await expect(page.getByText(/Resend a accepté/)).toBeVisible();
  assert.deepEqual(deliveries, ["camille@example.org"]);
  const declare = async (name: string, existing = false) => {
    await button(name).click();
    if (existing) await modal.getByLabel("Partir de").selectOption({ index: 1 });
    await button("Créer le brouillon").click();
    await expect(page.getByText(/Brouillon .* créé/)).toBeVisible();
  };
  await declare("Ajouter l’envoi à un brouillon");
  await button("Services").click();
  await button("Configurer le stockage").click();
  await button("Activer le stockage Milk").click();
  await expect(page.getByText("Stockage Milk activé.")).toBeVisible();
  await shot("services");
  await declare("Ajouter le stockage à un brouillon", true);
  await button("Tâches").click();
  await button("Nouvelle tâche").click();
  await modal.getByLabel("Partir de").selectOption({ index: 1 });
  await modal.getByLabel("Nom de la tâche").fill("nouveau_jour");
  await modal.getByLabel("Table de destination").selectOption("history");
  await modal.getByLabel("Source de day").selectOption("today");
  await shot("job-editor");
  await button("Créer le brouillon").click();
  await expect(page.getByText(/Brouillon .* créé/)).toBeVisible();
  const version = page.locator("article").filter({ hasText: "job nouveau_jour" });
  await expect(version).toHaveCount(1);
  const path = await version.getByRole("link", { name: /Voir l’aperçu/ }).getAttribute("href");
  assert.ok(path);
  await version.getByText("Reprendre ce brouillon avec un agent").click();
  await expect(version.locator(".draft-checkout code")).toContainText("milk checkout " + origin + path);
  await page.goto(path);
  await expect(page.frameLocator("iframe").locator("main")).toHaveText("Simulation · 1 image");
  assert.equal(deliveries.length, 1);
  await page.goto("/studio/studio");
  await version.getByRole("button", { name: "Examiner" }).click();
  await version.getByRole("button", { name: "Publier" }).click();
  await expect(modal.getByLabel("Activer les nouvelles tâches", { exact: false })).toBeChecked();
  await shot("schedule-release");
  await modal.getByRole("button", { name: "Publier", exact: true }).click();
  await expect(page.getByText("Version 2 en ligne.")).toBeVisible();
  const checkout = await (await page.request.get("/api/apps/studio/checkout")).json();
  assert.match(Buffer.from(checkout.source["milk.yaml"], "base64").toString(), /Garder cette ligne/);
  assert.ok(!JSON.stringify(checkout).includes(key));
  await button("Tâches").click();
  await expect(button("Suspendre")).toBeVisible();
  await expect(page.getByText(/Prochaine exécution/)).toBeVisible();
  await button("Exécuter maintenant").click();
  await modal.getByRole("button", { name: "Exécuter maintenant" }).click();
  await expect(page.getByRole("status")).toHaveText("Exécution manuelle · nouveau_jour · 1 ligne");
  await shot("tasks");
  await button("Données").click();
  await expect(page.locator("table tbody")).toContainText("job/nouveau_jour");
  await button("Avancé").click();
  await button("Domaines").click();
  await expect(page.getByRole("combobox", { name: "Domaine vérifié", exact: true })).toHaveValue("outils.example.org");
  await page.getByLabel("Nom de l’application").fill("rapport");
  await button("Attribuer").click();
  await expect(page.getByText("Adresse attribuée · rapport.outils.example.org")).toBeVisible();
  await expect(page.getByText("1 adresse", { exact: true })).toBeVisible();
  await shot("domains");
  await page.setViewportSize({ width: 360, height: 800 });
  await shot("domains-mobile");
  await page.getByLabel("Section du Studio").selectOption("Services");
  await expect(button("Modifier Resend")).toBeVisible();
  await shot("services-mobile");
  await page.goto("/apps/studio");
  await expect(page.frameLocator("iframe").locator("main")).toHaveText("Envoyé · 1 image");
  assert.equal(deliveries.length, 2);
  const pictures = page.frameLocator("iframe").getByRole("region", { name: "Photos" });
  await expect(pictures.locator(".mm-grid img")).toHaveCount(1);
  await pictures.locator("input").setInputFiles({ name: "album.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await expect(pictures.locator(".mm-grid img")).toHaveCount(2);
  await pictures.getByRole("button", { name: /album.png/ }).click();
  const lightbox = pictures.getByRole("dialog");
  await expect(lightbox.locator("img")).toBeVisible();
  await lightbox.getByRole("button", { name: "Supprimer" }).click();
  await lightbox.getByRole("button", { name: "Confirmer la suppression" }).click();
  await expect(pictures.locator(".mm-grid img")).toHaveCount(1);
  await expect(pictures.getByText("Image supprimée.")).toBeVisible();
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.goto("/studio/studio");
  await button("Accès").click();
  await page.getByText("Invités par e-mail", { exact: true }).click();
  await button("Autoriser une adresse").click();
  await modal.getByLabel("Pseudo de l’invité").fill("Alex");
  await modal.getByLabel("Adresse e-mail de l’invité").fill("guest@example.org");
  await button("Autoriser").click();
  await expect(page.getByText("guest@example.org", { exact: true })).toBeVisible();
  await expect(page.getByText(/Adresse autorisée. Aucun e-mail envoyé/)).toBeVisible();
  await expect(page.locator(".guest-directory .copy code")).toHaveText(origin + "/acces/studio");
  assert.equal(deliveries.length, 2);
  await shot("guests");
  const guest = await browser.newPage({ baseURL: origin, viewport: { width: 390, height: 844 } });
  guest.setDefaultTimeout(7500);
  guest.on("pageerror", e => errors.push(e.message));
  await guest.goto("/apps/studio");
  await guest.getByRole("link", { name: "Je suis invité par e-mail" }).click();
  await guest.getByLabel("Adresse e-mail").fill("guest@example.org");
  await guest.getByRole("button", { name: "Recevoir mon lien" }).click();
  await expect(guest.getByText("Consultez votre messagerie")).toBeVisible();
  assert.ok(signIn);
  await guest.goto(signIn);
  const confirm = guest.getByRole("button", { name: "Confirmer la connexion" });
  await expect(confirm).toBeVisible();
  assert.equal(guest.url(), origin + "/acces/studio");
  await confirm.click();
  await expect(guest.frameLocator("iframe").locator("main")).toHaveText("Invité Alex · 1 image");
  await guest.getByRole("button", { name: "Options Milk" }).click();
  await expect(guest.getByRole("button", { name: "Se déconnecter" })).toBeVisible();
  await page.locator(".guest-directory").getByRole("button", { name: "Révoquer" }).click();
  await modal.getByRole("button", { name: "Révoquer" }).click();
  await expect(page.getByText(/Accès invité révoqué/)).toBeVisible();
  await guest.reload();
  await expect(guest.getByRole("button", { name: "Recevoir mon lien" })).toBeVisible();
  assert.equal(deliveries.length, 3);
  await page.goto("/connections#resend");
  await button("Ajouter un expéditeur").click();
  await modal.getByLabel("Clé API Resend").fill(key);
  await button("Vérifier la clé").click();
  await modal.getByLabel("Nom affiché").fill("Rapports");
  await expect(modal.getByRole("combobox", { name: "Domaine", exact: true })).toHaveValue("example.org");
  await expect(modal.getByRole("button", { name: /Tous les projets/ })).toHaveAttribute("aria-pressed", "true");
  await modal.getByRole("button", { name: /Sur sélection/ }).click();
  await expect(modal.getByText("Aucun projet", { exact: true })).toBeVisible();
  const projectChoice = modal.getByRole("checkbox", { name: /\/studio/ });
  await projectChoice.check();
  await shot("sender-form");
  await button("Enregistrer l’expéditeur").click();
  await expect(page.getByText("0 app", { exact: false }).first()).toBeVisible();
  await page.goto("/studio/studio#services");
  await button("Modifier Resend").click();
  await modal.getByRole("combobox", { name: "Expéditeur", exact: true }).selectOption({ label: "bonjour@example.org · Équipe" });
  await expect(modal.locator("input[type=password]")).toHaveCount(0);
  await shot("sender-link");
  await button("Utiliser cet expéditeur").click();
  await expect(page.getByText("Expéditeur de l’équipe activé pour cette app.")).toBeVisible();
  await button("M’envoyer un test").click();
  await expect(page.getByText(/Resend a accepté/)).toBeVisible();
  assert.equal(deliveries.length, 4);
  await page.goto("/connections#resend");
  await expect(page.getByText("1 app · 1 / 500 tentatives sur 24 h")).toBeVisible();
  await shot("senders");
  await page.setViewportSize({ width: 360, height: 800 });
  await shot("senders-mobile");
  await button("Remplacer la clé").click();
  await modal.getByLabel("Nouvelle clé API Resend").fill(key);
  // Hold the refreshed list after a successful save. Opening the previous
  // revision's ACL here used to lose the dialog when the response arrived.
  async function saveAndReload(path: string, save: () => Promise<void>) {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const matches = (url: URL) => url.pathname === "/api/" + path && url.searchParams.get("manage") === "1";
    await page.route(matches, async route => { await waiting; await route.continue(); }, { times: 1 });
    try {
      await Promise.all([page.waitForRequest(req => matches(new URL(req.url()))), save()]);
      await expect(button("Accès des projets")).toHaveCount(0);
    } finally { release(); }
  }
  await saveAndReload("senders", async () => {
    await modal.getByRole("button", { name: "Remplacer la clé" }).click();
    await expect(page.getByText("Nouvelle clé active sur toutes les apps liées.")).toBeVisible();
  });
  await button("Accès des projets").click();
  await expect(projectChoice).toBeChecked();
  await projectChoice.uncheck();
  await expect(modal.getByText("Déconnexion immédiate")).toBeVisible();
  await shot("restricted-sender");
  await button("Enregistrer les accès").click();
  await expect(modal).toBeVisible();
  await modal.getByLabel("Je confirme la déconnexion").check();
  await button("Enregistrer les accès").click();
  await expect(page.getByText("Aucun projet autorisé", { exact: true })).toBeVisible();
  await button("Retirer").click();
  await modal.getByRole("button", { name: "Retirer" }).click();
  await expect(page.getByText("Expéditeur retiré et apps déconnectées.")).toBeVisible();
  await page.getByRole("link", { name: "Stockage" }).click();
  await button("Ajouter un bucket").click();
  await modal.getByLabel("Point d’accès HTTPS").fill("https://objects.example");
  await modal.getByLabel("Bucket", { exact: true }).fill("photos");
  await modal.getByLabel("Région").fill("auto");
  await modal.getByLabel("Access key ID").fill(random());
  await modal.getByLabel("Secret access key").fill(random());
  await modal.getByRole("button", { name: /Tous les projets/ }).click();
  await button("Vérifier et enregistrer").click();
  await expect(page.getByText("Tous les projets", { exact: true })).toBeVisible();
  assert.equal(objects.size, 0);
  await button("Accès des projets").click();
  await modal.getByRole("button", { name: /Sur sélection/ }).click();
  await projectChoice.check();
  await shot("restricted-bucket");
  await saveAndReload("buckets", () => button("Enregistrer les accès").click());
  await expect(page.getByText("1 projet autorisé", { exact: true })).toBeVisible();
  await page.goto("/studio/studio#services");
  await expect(button("Configurer Resend")).toBeVisible();
  await post("starters", { template: "comptoir", slug: "ventes" });
  const enable = await page.request.put("/api/apps/ventes/email", { headers: { origin },
    data: { key, name: "Rapports", from: "bonjour@example.org", recipients: "members" } });
  assert.equal(enable.status(), 200);
  await page.goto("/apps/ventes");
  const sales = page.frameLocator("iframe");
  await sales.getByRole("button", { name: "Nouvelle vente" }).click();
  await sales.getByLabel("Libellé").fill("Coffret privé");
  await sales.getByLabel("Montant").fill("42.86");
  await sales.getByRole("button", { name: "Enregistrer" }).click();
  await expect(sales.locator("#connection")).toHaveText("Données de l’équipe");
  await sales.getByRole("button", { name: "Préparer le bilan" }).click();
  await expect(sales.locator("#delivery")).toContainText("camille@example.org");
  await shot("report-live");
  assert.equal(deliveries.length, 4);
  await sales.getByRole("button", { name: "M’envoyer le bilan" }).click();
  await expect(sales.locator("#delivery")).toContainText("Resend a accepté");
  await expect(sales.locator("#send")).toBeHidden();
  assert.equal(deliveries.length, 5);
  assert.equal(deliveries.at(-1), "camille@example.org");
  assert.match(report, /42,86/);
  assert.doesNotMatch(report, /Coffret/);
  assert.equal(report, await sales.locator("#report-text").textContent());
  assert.deepEqual(errors, []);
});
