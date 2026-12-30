import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect } from "@playwright/test";
import { random } from "../composition/installation.mjs";

export const button = (scope, name) => scope.getByRole("button", { name, exact: true });
export const link = (scope, name) => scope.getByRole("link", { name, exact: true });
const field = (page, name) => page.getByLabel(name, { exact: true });

export async function confirm(scope, page, name) {
  await button(scope, name).click();
  await button(page.getByRole("dialog"), name).click();
}

// Read the same one-time value a user sees, without touching the system clipboard.
async function issued(page, action) {
  await button(page, action).click();
  const dialog = page.getByRole("dialog");
  const value = await dialog.locator("code").innerText();
  assert.ok(value.length > 20);
  await button(dialog, "Terminé").click();
  await expect(dialog).toHaveCount(0);
  return value;
}

const inviteToken = invite => decodeURIComponent(new URL(invite).hash.slice(7));

export async function joinWorkspace(site, browser, viewport, name, admin) {
  const { origin, root, bootstrap, secrets, guard } = site;
  const email = name.toLowerCase() + "@example.org";
  let invite = origin + "/join#token=" + bootstrap;
  if (admin) {
    await admin.goto("/members");
    await button(admin, "Inviter").click();
    await field(admin, "Adresse e-mail").fill(email);
    invite = await guard.issue(() => issued(admin, "Créer le lien"), inviteToken);
    assert.ok(invite.startsWith(origin + "/join#token="));
  } else {
    secrets.push(bootstrap);
  }
  const password = random();
  secrets.push(password);
  const page = await browser.newPage({
    baseURL: origin, viewport, hasTouch: viewport.width === 390, isMobile: viewport.width === 390,
  });
  page.setDefaultTimeout(8000);
  page.on("console", message => guard.observe(message.text()));
  page.on("pageerror", () => { site.pageError = true; });
  await page.goto(invite);
  await field(page, "Pseudo").fill(name);
  assert.ok(!new URL(page.url()).hash);
  await field(page, "Adresse e-mail").fill(email);
  await field(page, "Mot de passe").fill(password);
  await button(page, "Créer mon compte").click();
  await expect(page.getByRole("heading", { name: "Votre première application" })).toBeVisible();
  if (admin) await expect(link(page, "Équipe")).toHaveCount(0);

  await button(page, "Compte de " + name).click();
  await link(page, "Jetons CLI").click();
  await button(page, "Nouveau jeton").click();
  await field(page, "Nom du jeton").fill("Portable");
  const token = await guard.issue(() => issued(page, "Créer le jeton"));
  await page.reload();
  await expect(page.getByText("Portable")).toBeVisible();
  site.check(await page.content());
  site.check(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])));

  const home = join(root, name);
  mkdirSync(home);
  function cli(cwd, args, failure) {
    const result = spawnSync(process.execPath, [resolve("dist/cli.mjs"), ...args, "--json"], {
      cwd, env: { PATH: process.env.PATH, HOME: home }, encoding: "utf8", timeout: 30000,
      input: args[0] === "login" ? token + "\n" : undefined,
    });
    site.check(result.stdout + result.stderr);
    assert.equal(result.status, failure ? 1 : 0, "milk " + args[0]);
    const value = JSON.parse(result.stdout);
    assert.equal(value.error?.code, failure);
    return value;
  }
  cli(home, ["login", origin, "--token-stdin"]);
  return { page, home, name, email, cli };
}

export async function studioSection(page, section) {
  if (page.viewportSize().width <= 850) return page.getByLabel("Section du Studio").selectOption(section);
  const menu = button(page, "Avancé");
  if (await menu.getAttribute("aria-expanded") === "false" && !await button(page, section).isVisible()) {
    await menu.click();
  }
  return button(page, section).click();
}

export async function grant(page, slug, member, role) {
  await page.goto("/studio/" + slug);
  await studioSection(page, "Accès");
  await field(page, "Membre").selectOption({ label: member.name + " · " + member.email });
  await field(page, "Rôle").selectOption(role);
  await confirm(page, page, "Accorder l’accès");
  await expect(page.getByText("Accès mis à jour.")).toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: member.email });
  await expect(row).toContainText(role === "editor" ? "Éditeur" : "Utilisateur");
}
