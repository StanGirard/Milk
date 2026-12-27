import { test } from "node:test";
import { expect } from "@playwright/test";
import { fixture } from "./fixture.mjs";

async function player(t, mobile) {
  const f = await fixture(t, mobile);
  const { page } = f;
  await page.addInitScript(() => {
    if (window !== parent) return;
    window.shutdowns = [];
    const send = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (message, ...args) {
      if (message?.type === "milk:disconnect") window.shutdowns.push(message);
      return send.call(this, message, ...args);
    };
  });
  await page.route("**/sdk.js", (route) =>
    route.fulfill({
      path: "dist/sdk.js",
      contentType: "text/javascript",
      headers: { "Access-Control-Allow-Origin": "*" },
    }),
  );
  await page.route("**/_milk/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: `<!doctype html><html lang="fr">
      <meta charset="utf-8"><meta name="viewport" content="width=device-width">
      <style>body { font: 18px sans-serif; margin: 6%; color: #cfee9a; background:#191e19; }
        h1 { font-size: clamp(40px,9vw,100px); margin: 0; } output { color: white; }</style>
      <h1>Signal</h1><output>Chargement…</output>
      <script>
        window.connections = 0;
        addEventListener("message", event => {
          if (event.data?.type !== "milk:connect") return;
          window.connections++;
          window.count = event.ports.length;
          event.ports[0].postMessage({ id:"bad", op:"auth.user", args:{}, slug:"other" });
          event.ports[0].postMessage({ id:"bad", op:"auth.user", args:{ actor:"other" } });
          parent.postMessage({ type:"milk:ready", v:1 }, "*");
        });
        window.run = () => milk.auth.getUser().then(
          user => document.querySelector("output").textContent = "Bonjour " + user.name,
          error => document.querySelector("output").textContent = error.code
        );
      </script>
      <script src="/sdk.js"></script><script>run()</script></html>`,
    }),
  );
  return f;
}

for (const mobile of [false, true]) {
  test(
    "built SDK with one opaque port, frozen context, explicit shutdown " + (mobile ? "preview" : "live"),
    async (t) => {
      const { page, state, button, shot } = await player(t, mobile);
      if (!mobile) state.app.role = "viewer";
      await page.goto(mobile ? "/apps/signal/preview/proposal" : "/apps/signal");
      const frame = page.locator("iframe");
      await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
      await expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
      await expect(page.frameLocator("iframe").locator("output")).toHaveText("Bonjour Lou Bernard");
      const revisionId = mobile ? "proposal" : "current";
      const pair = [mobile ? "preview" : "production", "2"];
      expect(state.headers).toEqual([pair, pair]);
      expect(state.frames).toEqual([{ revisionId }]);
      expect(state.runtime).toEqual([{ revisionId, request: { id: "1", op: "auth.user", args: {} } }]);
      expect(await page.frames()[1].evaluate(() => [self.origin, connections, count])).toEqual([
        "null",
        1,
        1,
      ]);
      if (mobile) await expect(page.getByText(/Connecteurs simulés/)).toBeVisible();
      await expect(page.getByRole("banner")).toHaveCount(0);
      await shot("player");
      await button("Réduire").click();
      expect(
        await frame.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return (
            rect.bottom === innerHeight &&
            rect.top >= document.querySelector("nav").getBoundingClientRect().bottom
          );
        }),
      ).toBe(true);
      await button("Développer").click();
      await button("Recharger").click();
      await expect.poll(() => state.runtime.length).toBe(2);
      expect(await page.evaluate(() => window.shutdowns)).toEqual([{ type: "milk:disconnect", v: 1 }]);
      state.fail["/api/apps/signal/runtime"] = 409;
      await page.frames()[1].evaluate(() => {
        window.run();
      });
      await expect(page.getByRole("alert")).toContainText(/Conflit/);
      await expect(frame).toHaveCount(0);
      expect(await page.evaluate(() => window.shutdowns.length)).toBe(2);
    },
  );
}

test("reject unrelated, non-opaque and invalid ready events, never rebind a navigated frame", async (t) => {
  const { page, state } = await fixture(t);
  await page.route("**/_milk/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<script>
      window.connected = 0;
      addEventListener("message", e => { if (e.ports.length) window.connected++ });
      parent.postMessage({ type:"milk:ready", v:2 }, "*");
      parent.postMessage({ type:"milk:ready", v:1, extra:true }, "*");
    </script>`,
    }),
  );
  await page.goto("/apps/signal");
  await expect(page.getByText("En ligne · v2")).toBeVisible();
  await page.evaluate(() => {
    const data = { type: "milk:ready", v: 1 };
    const source = document.querySelector("iframe").contentWindow;
    dispatchEvent(new MessageEvent("message", { data, source: window, origin: "null" }));
    dispatchEvent(new MessageEvent("message", { data, source, origin: location.origin }));
  });
  await expect(page.getByRole("status")).toHaveText("En ligne · v2");
  expect(await page.frames()[1].evaluate(() => window.connected)).toBe(0);
  await page.frames()[1].evaluate(() => {
    parent.postMessage({ type: "milk:ready", v: 1 }, "*");
  });
  await expect(page.getByText(/Connecté/)).toBeVisible();
  await expect.poll(() => page.frames()[1].evaluate(() => window.connected)).toBe(1);
  await page.frames()[1].evaluate(() => location.reload());
  await expect(page.getByRole("alert")).toContainText(/Accès/);
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(state.frames).toHaveLength(1);
});

test("reject external frame URL and prevent preview fallback or stale session reuse", async (t) => {
  const { page, state } = await player(t);
  await page.goto("/apps/signal/preview/unknown");
  await expect(page.getByRole("alert")).toBeVisible();
  expect(state.frames).toHaveLength(0);
  const url = state.frameURL;
  state.frameURL = "https://example.org/_milk/fixture/index.html";
  await page.goto("/apps/signal");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);
  state.frameURL = url;
  await page.reload();
  await expect(page.frameLocator("iframe").locator("output")).toHaveText("Bonjour Lou Bernard");
  state.user = null;
  await page.frames()[1].evaluate(() => {
    window.run();
  });
  await expect(page.getByRole("alert")).toContainText(/Session expirée/);
  expect(state.runtime).toHaveLength(1);
});

test("reload cancels a pending frame and mismatched replies never reach the SDK as data", async (t) => {
  const { page, state, button } = await player(t);
  const pending = Promise.withResolvers();
  const release = Promise.withResolvers();
  const finished = Promise.withResolvers();
  await page.route(
    "**/api/apps/signal/frame",
    async (route) => {
      pending.resolve();
      await release.promise;
      try {
        await route.fulfill({ json: { url: state.frameURL.replace("fixture", "expired") } });
      } finally {
        finished.resolve();
      }
    },
    { times: 1 },
  );
  await page.route(
    "**/api/apps/signal/runtime",
    (route) =>
      route.fulfill({
        json: { id: "different", ok: true, data: { name: "Unexpected" } },
      }),
    { times: 1 },
  );
  await page.goto("/apps/signal");
  await pending.promise;
  await button("Recharger").click();
  await expect(page.frameLocator("iframe").locator("output")).toHaveText("UNAVAILABLE");
  release.resolve();
  await finished.promise;
  await page.frames()[1].evaluate(() => window.run());
  await expect(page.frameLocator("iframe").locator("output")).toHaveText("Bonjour Lou Bernard");
  await expect(page.locator("iframe")).toHaveCount(1);
  await expect(page.locator("iframe")).toHaveAttribute("src", state.frameURL);
});
