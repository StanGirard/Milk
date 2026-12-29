import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { parse } from "yaml";
import { installation, random } from "../composition/installation.mjs";

test("organization signup, real starters, private checkout, sharing and a cross-organization link", async t => {
  const { root, origin, bootstrap, cli } = await installation(t, { signup: true });
  const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
  t.after(() => browser.close());
  const open = width => browser.newPage({
    baseURL: origin, viewport: { width, height: 840 }, hasTouch: width < 500, locale: "fr-FR",
  });
  const owner = await open(1280);
  const guest = await open(360);
  const shot = async (page, name) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (!process.env.CONTROL_SCREENSHOTS) return;
    mkdirSync(process.env.CONTROL_SCREENSHOTS, { recursive: true, mode: 0o700 });
    await page.screenshot({ path: join(process.env.CONTROL_SCREENSHOTS, name + ".png"), animations: "disabled" });
  };
  const api = async (page, path, data, status = 200) => {
    const r = await page.request.fetch(origin + "/api/" + path, {
      method: data ? "POST" : "GET", data, headers: { origin }, maxRedirects: 0,
    });
    assert.equal(r.status(), status, path);
    return r.json();
  };
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  await api(owner, "join", { token: bootstrap, name: "Camille", email: "camille@example.org", password: random() });
  const token = (await api(owner, "tokens", { name: "Project" })).token;
  assert.equal(cli(root, token, "whoami").organization.id, "default");
  await owner.goto("/");
  await expect(owner.getByRole("heading", { name: "Partir d’un modèle" })).toBeVisible();
  await shot(owner, "starters");
  await owner.getByRole("button", { name: /^Pistes/ }).click();
  const slug = owner.getByLabel("Adresse de l’application");
  await slug.fill("not valid");
  await expect(button(owner, "Créer et ouvrir")).toBeDisabled();
  await slug.fill("festival");
  await button(owner, "Créer et ouvrir").click();
  await expect(owner).toHaveURL(origin + "/apps/festival");
  await expect(owner.frameLocator("iframe").getByRole("link", { name: /Votes/ })).toBeVisible();

  const viewerMail = "lou@example.org";
  await guest.goto("/register");
  await guest.getByLabel("Nom de l’organisation").fill("Studio Indigo");
  await guest.getByLabel("Pseudo").fill("Lou Martin");
  await guest.locator("[name=email]").fill(viewerMail);
  await guest.locator("[name=password]").fill(random());
  await button(guest, "Créer mon organisation").tap();
  await expect(guest.getByRole("heading", { name: "Partir d’un modèle" })).toBeVisible();
  await shot(guest, "starters-mobile");
  const studio = (await api(guest, "organizations")).current;
  const guestToken = (await api(guest, "tokens", { name: "Studio" })).token;
  assert.equal(cli(root, guestToken, "whoami").organization.id, studio);
  await api(guest, "apps/festival", undefined, 404);
  await guest.getByRole("button", { name: /^Signal/ }).tap();
  await guest.getByLabel("Adresse de l’application").fill("festival");
  await button(guest, "Créer et ouvrir").tap();
  await expect(guest.getByRole("alert")).toContainText("adresse est déjà prise");
  await shot(guest, "starter-configure-mobile");
  await api(guest, "starters", { template: "../missing", slug: "hello" }, 400);
  for (const template of ["point-du-matin", "signal"]) {
    const slug = "mon-" + template;
    const copy = cli(root, token, "create", template, slug);
    assert.equal(copy.url, origin + "/apps/" + slug);
    assert.equal(copy.checkout, "milk checkout " + copy.url);
    cli(root, token, "checkout", copy.url);
    assert.equal(parse(readFileSync(join(root, slug, "milk.yaml"), "utf8")).app, slug);
    assert.ok(readFileSync(join(root, slug, "DESIGN.md"), "utf8").length);
    assert.equal(cli(join(root, slug), token, "access").organization, false);
  }
  assert.equal(cli(root, token, "apps").apps.length, 3);
  // A second proposal must not change the checkout command from milk create.
  const proposal = cli(root, token, "create", "stock", "atelier", "--draft");
  assert.equal(proposal.checkout, "milk checkout " + proposal.url);
  const updated = await api(owner, "apps/atelier/drafts", { version: 0, revisionId: proposal.revisionId, email: true });
  assert.notEqual(updated.revisionId, proposal.revisionId);
  const original = cli(root, token, ...proposal.checkout.split(" ").slice(1), "--into", "first");
  const latest = cli(root, token, "checkout", "atelier", "--into", "latest");
  assert.equal(original.revisionId, proposal.revisionId);
  assert.equal(latest.revisionId, updated.revisionId);
  const services = dir => parse(readFileSync(join(root, dir, "milk.yaml"), "utf8")).services;
  assert.equal(services("first").email, undefined);
  assert.equal(services("latest").email, true);
  const report = cli(root, token, "create", "tresorerie", "solde", "--balance-action", "stripe_eur", "--slack-action", "alerte");
  assert.equal(report.preview, true);
  assert.equal(report.version, 0);
  cli(root, token, "checkout", report.url);
  assert.deepEqual(services("solde").api, ["stripe_eur", "alerte"]);
  assert.equal(services("solde").jobs.matin.action.api, "stripe_eur");
  assert.match(readFileSync(join(root, "solde/web/delivery.js"), "utf8"), /milk\.api\.call\("alerte"/);
  const basic = await api(owner, "starters", { template: "tresorerie", slug: "euro" });
  assert.equal(basic.preview, true);
  await api(owner, "starters", { template: "tresorerie", slug: "euro-live", mode: "publish" }, 409);
  await api(owner, "starters", { template: "stock", slug: "bad", balanceAction: "x" }, 400);
  // A slug that is also a YAML scalar must stay a string on checkout.
  assert.equal(cli(root, token, "create", "signal", "true").slug, "true");
  cli(root, token, "checkout", origin + "/apps/true");
  assert.equal(parse(readFileSync(join(root, "true/milk.yaml"), "utf8")).app, "true");
  cli(root, token, "checkout", origin + "/apps/festival");
  const folder = join(root, "festival");
  const { token: invitation } = await api(owner, "invites", { email: viewerMail });
  await guest.goto("/join#token=" + encodeURIComponent(invitation));
  await button(guest, "Accepter l’invitation").tap();
  await expect(button(guest, "Organisation active · Mon organisation")).toBeVisible();
  await api(guest, "apps/festival", undefined, 404);
  assert.equal(cli(folder, token, "access", "organization").organization, true);
  assert.equal((await api(guest, "apps/festival")).role, "viewer");
  await api(guest, "apps/festival/checkout", undefined, 403);
  assert.equal(cli(root, guestToken, "apps").apps.length, 0);
  await api(guest, "organizations/" + studio + "/switch", {});
  await guest.goto("/apps/festival");
  await button(guest, "Ouvrir dans Mon organisation").tap();
  await expect(guest.frameLocator("iframe").getByRole("link", { name: /Votes/ })).toBeVisible();
  const visibility = "/api/apps/festival/public-access";
  const setPublic = async (fields, password) => {
    const { version, revisionId, shareId } = await api(owner, "apps/festival/public-access");
    const result = await owner.request.put(origin + visibility, {
      headers: { origin }, data: { version, revisionId, shareId, fields, password },
    });
    assert.equal(result.status(), 200);
  };
  assert.equal(cli(folder, token, "access").public, false);
  await setPublic({}, "Le toit du festival 2032");
  const protectedAccess = cli(folder, token, "access");
  assert.equal(protectedAccess.public, true);
  assert.equal(protectedAccess.passwordProtected, true);
  assert.match(protectedAccess.warning, /link password/);
  assert.equal(cli(folder, token, "status").passwordProtected, true);
  assert.equal(cli(root, token, "apps").apps.find(app => app.slug === "festival").passwordProtected, true);
  await setPublic({}, null);
  const change = cli(folder, token, "access", "private");
  assert.equal(change.organization, false);
  assert.equal(change.public, true);
  assert.match(change.warning, /publicly readable/);
  assert.equal(change.accessUrl, origin + "/studio/festival#acces");
  assert.equal(cli(folder, token, "status").public, true);
  assert.equal(cli(root, token, "apps").apps.find(app => app.slug === "festival").public, true);
  await setPublic(null);
  assert.equal(cli(folder, token, "access").public, false);
  await api(guest, "apps/festival", undefined, 404);
  await guest.goto("/join#token=" + encodeURIComponent(invitation));
  await button(guest, "Accepter l’invitation").tap();
  await expect(guest.getByRole("alert")).toContainText("Invitation refusée");
  await expect(button(guest, "Se déconnecter")).toBeVisible();
});
