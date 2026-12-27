// Run after npm run build with node --import tsx --test apps/control/tests/account.browser.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { chromium, expect } from "@playwright/test";
import { Hono } from "hono";
import { registerAuth } from "../../server/src/auth/index.js";
import { migrate } from "../../server/src/base/index.js";
import { cluster } from "../../../tests/auth/cluster.js";

test("a member changes their password in the built portal on desktop and mobile", async t => {
  const pool = cluster(t);
  await migrate(pool);
  const app = new Hono();
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const publicOrigin = "http://localhost:" + address.port;
  const bootstrapToken = randomUUID();
  registerAuth(app, { publicOrigin, pool, secret: randomUUID(), bootstrapToken });
  app.get("/assets/*", serveStatic({ root: "dist/web" }));
  app.get("/login", serveStatic({ path: "dist/web/index.html" }));
  app.get("/tokens", serveStatic({ path: "dist/web/index.html" }));

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const admin = await browser.newContext({ baseURL: publicOrigin, extraHTTPHeaders: { Origin: publicOrigin } });
  const joined = await admin.request.post("/api/join", {
    data: { token: bootstrapToken, name: "Admin", email: "admin@milk.test", password: randomUUID() },
  });
  assert.equal(joined.status(), 200);

  for (const mobile of [false, true]) {
    const size = mobile ? "mobile" : "desktop";
    const email = size + "@milk.test";
    const invite = await admin.request.post("/api/invites", { data: { email } });
    assert.equal(invite.status(), 200);
    const password = randomUUID();
    const replacement = randomUUID();
    const page = await browser.newPage({
      baseURL: publicOrigin, locale: "fr-FR", isMobile: mobile, hasTouch: mobile,
      viewport: mobile ? { width: 360, height: 740 } : { width: 1360, height: 880 },
    });
    page.setDefaultTimeout(5000);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const field = (name: string) => page.getByLabel(name, { exact: true });
    const account = button("Compte de Camille");
    const dialog = page.getByRole("dialog");
    async function screenshot(stage: string) {
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      const dir = process.env.CONTROL_SCREENSHOTS;
      if (dir) {
        await mkdir(dir, { recursive: true });
        await page.screenshot({ path: resolve(dir, `password-${size}-${stage}.png`) });
      }
    }
    async function login(value: string) {
      await field("Adresse e-mail").fill(email);
      await field("Mot de passe").fill(value);
      await button("Se connecter").click();
      await expect(account).toBeVisible();
    }
    const member = await page.request.post("/api/join", {
      headers: { Origin: publicOrigin },
      data: { name: "Camille", email, password, token: (await invite.json()).token },
    });
    assert.equal(member.status(), 200);
    const minted = await page.request.post("/api/tokens", {
      headers: { Origin: publicOrigin }, data: { name: "Portable" },
    });
    assert.equal(minted.status(), 200);
    await page.goto("/tokens");
    await expect(page.getByText("Portable")).toBeVisible();
    const current = field("Mot de passe actuel");
    const next = field("Nouveau mot de passe");
    const confirm = field("Confirmer le nouveau mot de passe");
    const submit = button("Enregistrer le mot de passe");
    const open = async () => {
      if (mobile) await account.tap();
      else await account.press("Enter");
      await expect(page.getByRole("link", { name: "Jetons CLI", exact: true })).toHaveAttribute("href", "/tokens");
      await expect(button("Se déconnecter")).toBeEnabled();
      await button("Changer mon mot de passe").click();
      await expect(current).toBeFocused();
    };
    await open();
    await expect(current).toHaveAttribute("autocomplete", "current-password");
    await expect(next).toHaveAttribute("autocomplete", "new-password");
    await expect(confirm).toHaveAttribute("autocomplete", "new-password");
    await expect(dialog).toContainText("jetons CLI seront révoqués");
    await screenshot("form");
    await current.fill(randomUUID());
    await page.keyboard.press("Escape");
    await expect(account).toBeFocused();
    await open();
    expect(await current.inputValue() === "").toBe(true);

    const attempts: string[][] = [];
    page.on("request", req => {
      if (req.url() === publicOrigin + "/api/password") attempts.push(Object.keys(req.postDataJSON()).sort());
    });
    await submit.click();
    await expect(current).toBeFocused();
    await current.fill(password);
    await next.fill(password.slice(0, 7));
    await submit.click();
    await expect(next).toBeFocused();
    await next.fill(password);
    await confirm.fill(password);
    await submit.click();
    await expect(page.getByRole("alert")).toContainText("différent");
    await next.fill(replacement);
    await submit.click();
    await expect(page.getByRole("alert")).toContainText("ne correspondent pas");
    expect(attempts).toHaveLength(0);
    await confirm.fill(replacement);
    await current.fill(randomUUID());
    await submit.click();
    await expect(page.getByRole("alert")).toContainText("actuel est incorrect");
    await screenshot("retry");
    await current.fill(password);
    if (mobile) await submit.tap();
    else await current.press("Enter");
    await expect(dialog.getByRole("status")).toContainText("Mot de passe modifié");
    await expect(dialog.locator("input")).toHaveCount(0);
    await expect(button("Terminé")).toBeFocused();
    await screenshot("success");
    expect(attempts).toEqual(Array(2).fill(["currentPassword", "newPassword"]));
    await button("Terminé").click();
    await expect(page.getByText(/pas encore de jeton/)).toBeVisible();
    await account.click();
    await button("Se déconnecter").click();
    await expect(button("Se connecter")).toBeVisible();
    await page.goto("/tokens");
    await login(replacement);
    await page.close();
  }
});
