import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { installation } from "../composition/installation.mjs";
import { joinWorkspace } from "../e2e/clients.mjs";
import { consoleGuard } from "../e2e/console.ts";

const shots = mkdtempSync(join(tmpdir(), "milk-chat-"));
console.log("Player screenshots", shots);

async function publishChat(owner, origin) {
  owner.cli(owner.home, ["init", "conversation"]);
  const dir = join(owner.home, "conversation");
  const response = await fetch(origin + "/r/agent-chat.json", { redirect: "error" });
  assert.equal(response.status, 200);
  const { files } = await response.json();
  for (const name of ["agent-chat.js", "agent-chat.css"]) {
    const file = files.find(item => item.target === "src/milk-ui/" + name);
    writeFileSync(join(dir, "web", name), file.content);
  }
  writeFileSync(join(dir, "web/index.html"), `<!doctype html>
<html lang="fr">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Conversation</title>
<link rel="stylesheet" href="./agent-chat.css">
<main></main>
<script type="module">
  import { agentChat } from "./agent-chat.js"
  window.calls = []
  document.querySelector("main").append(agentChat({
    label: "Guide",
    async onSend(text, history) {
      window.calls.push({ text, history })
      if (window.calls.length === 1) throw new Error("Indisponible")
      return new Promise(resolve => { window.reply = resolve })
    }
  }))
</script>`);
  return owner.cli(dir, ["deploy"]).url;
}

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`@milk/agent-chat in the Milk player at ${viewport.width}px`, async t => {
    const secrets = [];
    const site = {
      ...await installation(t), secrets, guard: consoleGuard(secrets),
      check(text) {
        assert.ok(!secrets.some(value => text.includes(value)), "credential exposed");
      },
    };
    const browser = await chromium.launch({
      args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"],
    });
    t.after(() => browser.close());
    // Keep Playwright diagnostics containing account details out of test output.
    const owner = await joinWorkspace(site, browser, viewport, "Camille")
      .catch(() => assert.fail("Owner registration or CLI login failed"));
    const url = await publishChat(owner, site.origin);
    const { page } = owner;
    let blocked = 0;
    await page.route("**/*", route => {
      const request = new URL(route.request().url());
      if (request.origin === site.origin && !request.pathname.startsWith("/r/")) return route.continue();
      blocked++;
      return route.abort();
    });
    let formWarnings = 0;
    page.on("console", message => {
      if (/form submission|allow-forms|form-action/i.test(message.text())) formWarnings++;
    });
    await page.goto(url);
    await expect(page.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
    const frame = page.frameLocator("iframe");
    const log = frame.getByRole("log", { name: "Guide" });
    const empty = log.getByText("Commencez la conversation.");
    const input = frame.getByRole("textbox", { name: "Message" });
    const send = frame.getByRole("button", { name: "Envoyer" });
    const status = frame.getByRole("status");
    await expect(empty).toBeVisible();
    assert.equal(await input.evaluate(() => window.origin), "null");
    let navigations = 0;
    page.on("framenavigated", () => navigations++);
    const activate = () => viewport.width === 390 ? send.tap() : send.click();
    await expect(input).toHaveAttribute("placeholder", "Écrire un message…");
    await activate();
    assert.equal(formWarnings, 0, "sandbox blocked form submission");
    await expect(send).toHaveAttribute("type", "button");
    await expect(status).toHaveText("Saisissez un message.");
    await expect(input).toBeFocused();
    await input.fill("Bonjour");
    await input.press("Enter");
    await input.pressSequentially("Guide");
    const text = "Bonjour\nGuide";
    await expect(input).toHaveValue(text);
    await activate();
    await expect(status).toContainText("Envoi impossible");
    await expect(input).toHaveValue(text);
    await expect(empty).toBeVisible();
    await expect(input).toBeFocused();

    await input.press("Tab");
    await expect(send).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(status).toHaveText("Réponse en cours…");
    await expect(input).not.toBeEditable();
    await expect(send).toBeDisabled();
    await page.keyboard.press("Space");
    const attempt = { text, history: [] };
    assert.deepEqual(await input.evaluate(() => window.calls), [attempt, attempt]);
    await input.evaluate(() => window.reply("Bienvenue !"));
    assert.equal(await log.locator("[data-role=user] p").innerText(), text);
    await expect(log.locator("[data-role=assistant] p")).toHaveText("Bienvenue !");
    await expect(empty).toHaveCount(0);
    await expect(status).toBeEmpty();
    await expect(input).toHaveValue("");
    await expect(input).toBeEditable();
    await expect(input).toBeFocused();
    await expect(send).toBeEnabled();
    await expect(send).toBeInViewport();
    assert.ok(await frame.locator("html").evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.screenshot({ path: join(shots, viewport.width + ".png") });

    await input.fill("Merci");
    await activate();
    await expect(status).toHaveText("Réponse en cours…");
    assert.deepEqual(await input.evaluate(() => window.calls.at(-1)), {
      text: "Merci", history: [{ role: "user", text }, { role: "assistant", text: "Bienvenue !" }],
    });
    await input.evaluate(() => window.reply("Avec plaisir."));
    await expect(log.locator("[data-role=assistant] p")).toHaveText(["Bienvenue !", "Avec plaisir."]);
    assert.equal(navigations, 0);
    assert.equal(formWarnings, 0);
    assert.equal(blocked, 0);
    assert.ok(!site.pageError && site.guard.safe());
  });
}
