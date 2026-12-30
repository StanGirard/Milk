import { test } from "node:test";
import { expect } from "@playwright/test";
import { fixture } from "./fixture.mjs";

async function player(t, mobile, history) {
  const f = await fixture(t, mobile, history);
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

test("slow app entry keeps an accessible status without the Milk splash, including on reload", async t => {
  const { page, state } = await player(t);
  for (const [url, pending] of [
    ["/apps/signal", "/api/me"],
    ["/apps/signal", "/api/organizations"],
    ["/apps/signal/preview/proposal", "/api/me"],
    ["/apps/signal?visiteur", "/api/public/signal"],
    ["/acces/signal", "/api/apps/signal/guest"],
  ]) {
    const gate = Promise.withResolvers();
    const match = url => url.pathname === pending;
    await page.route(match, async route => {
      await gate.promise;
      if (pending.endsWith("/guest")) return route.fulfill({ json: { session: null } });
      return route.fallback();
    }, { times: 1 });
    const request = page.waitForRequest(req => match(new URL(req.url())));
    if (pending === "/api/organizations") await page.reload();
    else await page.goto(url);
    await request;
    try {
      await expect(page.getByRole("status")).toContainText("Chargement");
      await expect(page.locator(".splash svg")).toHaveCount(0);
    } finally {
      gate.resolve();
    }
    if (url.includes("visiteur")) await expect(page.getByRole("heading", { name: "Page introuvable" })).toBeVisible();
    else if (url.startsWith("/acces/")) await expect(page.getByRole("heading", { name: "Se connecter par e-mail" })).toBeVisible();
    else await expect(page.frameLocator("iframe").locator("output")).toHaveText("Bonjour Lou Bernard");
  }
  expect(state.frames).toHaveLength(3);
});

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
      const pair = [mobile ? "preview" : "production", "2", state.user.id];
      expect(state.headers).toEqual([pair, pair]);
      expect(state.frames).toEqual([{ revisionId }]);
      expect(state.runtime).toEqual([{ revisionId, request: { id: "1", op: "auth.user", args: {} } }]);
      expect(await page.frames()[1].evaluate(() => [self.origin, connections, count])).toEqual([
        "null",
        1,
        1,
      ]);
      if (mobile) {
        await expect(page.getByText("Aperçu", { exact: true })).toBeVisible();
        await expect(page.getByText("Connexions de test uniquement")).toBeVisible();
      }
      await expect(page.getByRole("banner")).toHaveCount(0);
      await shot("player");
      if (mobile) {
        await button("Réduire").click();
        await expect(page.getByText("Aperçu · Connexions de test")).toBeVisible();
        expect(await frame.evaluate(element => {
          const rect = element.getBoundingClientRect();
          return rect.bottom === innerHeight && rect.top >= document.querySelector("nav").getBoundingClientRect().bottom;
        })).toBe(true);
        await button("Développer").click();
      } else {
        await expect(page.locator("nav")).toHaveCount(0);
        expect(await frame.evaluate(element => {
          const rect = element.getBoundingClientRect();
          return rect.bottom === innerHeight && rect.top === 0;
        })).toBe(true);
        await button("Options Milk").click();
        await expect(page.getByRole("link", { name: "Réglages de l’application" })).toHaveCount(0);
        await button("Déplacer à gauche").click();
        expect((await button("Options Milk").boundingBox()).x).toBeLessThan(140);
        await button("Options Milk").click();
      }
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

      const alert = page.getByRole("alert");
      const live = alert.getByRole("link", { name: "Ouvrir la version en ligne" });
      await expect(live).toHaveAttribute("href", "/apps/signal");
      await expect(alert).not.toContainText("diagnostic interne");
      await expect(alert.getByRole("button")).toHaveCount(0);
      if (mobile) {
        await expect(page.getByText("Données fictives")).toBeVisible();
        await expect(alert).toContainText("données réelles");
        await page.setViewportSize({ width: 320, height: 568 });
      }
      await shot("conflict");
      expect(new URL(page.url()).pathname).toBe(mobile ? "/apps/signal/preview/proposal" : "/apps/signal");
      expect(state.frames).toEqual([{ revisionId }, { revisionId }]);

      delete state.fail["/api/apps/signal/runtime"];
      state.app.version++;
      state.app.revisionId = "next";
      await live.click();
      await button("Options Milk").click();
      await expect(page.getByRole("status")).toContainText("En ligne · v3");
      await expect(page.frameLocator("iframe").locator("output")).toHaveText("Bonjour Lou Bernard");
      expect(new URL(page.url()).pathname).toBe("/apps/signal");
      expect(state.frames.at(-1)).toEqual({ revisionId: "next" });
      expect(state.headers.at(-1)).toEqual(["production", "3", state.user.id]);
    },
  );
}

test("closed previews and revoked access lead back to the shelf without opening production", async (t) => {
  const { page, state, shot } = await player(t, true);
  state.app.version++;
  for (const path of ["/apps/signal/preview/proposal", "/apps/signal"]) {
    if (path === "/apps/signal") state.fail["/api/apps/signal"] = 404;
    await page.goto(path);
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("Accès refusé");
    await expect(alert.getByRole("link")).toHaveCount(1);
    await expect(alert.getByRole("button")).toHaveCount(0);
    await shot(path.endsWith("proposal") ? "closed" : "revoked");
    expect(new URL(page.url()).pathname).toBe(path);
    await alert.getByRole("link", { name: "Mes applications" }).click();
    await expect(page.getByRole("heading", { name: "Mes applications" })).toBeVisible();
    expect(state.frames).toEqual([]);
  }
});

test("retry a temporary failure on the same preview, then reconnect through the session gate", async (t) => {
  const { page, state, button, shot } = await player(t, true);
  const path = "/apps/signal/preview/proposal";
  state.fail["/api/apps/signal/frame"] = 503;
  await page.goto(path);
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Service indisponible");
  await expect(alert).not.toContainText("diagnostic interne");
  await shot("temporary");
  delete state.fail["/api/apps/signal/frame"];
  await button("Recharger la page").click();
  await expect(page.frameLocator("iframe").locator("output")).toHaveText("Bonjour Lou Bernard");
  expect(state.frames).toEqual([{ revisionId: "proposal" }]);
  state.user = null;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(alert).toContainText("Session expirée");
  await expect(page.locator("iframe")).toHaveCount(0);
  await shot("expired");
  await button("Se reconnecter").click();
  await expect(page.getByRole("heading", { name: "Se connecter" })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(path);
  expect(state.frames).toHaveLength(1);
});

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
  await page.getByRole("button", { name: "Options Milk" }).click();
  await expect(page.getByRole("status")).toHaveText("En ligne · v2");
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
  expect(state.requests).not.toContain("/api/public/signal");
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
  state.user = { id: "b", name: "Camille", email: "camille@example.test" };
  await page.getByRole("button", { name: "Options Milk" }).click();
  await page.getByRole("button", { name: "Recharger", exact: true }).click();
  await expect(page.frameLocator("iframe").locator("output")).toHaveText("Bonjour Camille");
  expect(state.frames).toHaveLength(3); // Rejected URL, first account, second account.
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
  await button("Options Milk").click();
  await button("Recharger").click();
  await expect(page.frameLocator("iframe").locator("output")).toHaveText("UNAVAILABLE");
  release.resolve();
  await finished.promise;
  await page.frames()[1].evaluate(() => window.run());
  await expect(page.frameLocator("iframe").locator("output")).toHaveText("Bonjour Lou Bernard");
  await expect(page.locator("iframe")).toHaveCount(1);
  await expect(page.locator("iframe")).toHaveAttribute("src", state.frameURL);
});

test("back and forward reauthorize the standalone player on persisted pageshow", async (t) => {
  const { page, state } = await player(t, false, true);
  await page.addInitScript(() => {
    if (window !== parent) return;
    addEventListener("pageshow", (event) => {
      if (event.persisted) sessionStorage.setItem("restored", location.pathname);
    });
  });
  await page.goto("/apps/signal");
  const output = page.frameLocator("iframe").locator("output");
  await expect(output).toHaveText("Bonjour Lou Bernard");
  await page.getByRole("link", { name: "Milk" }).click();
  await expect(page.getByRole("banner")).toBeVisible();
  state.app.revisionId = "next";
  state.app.version++;
  state.user = { id: "b", name: "Camille", email: "camille@example.test" };
  await page.evaluate(() => history.back());
  await expect(output).toHaveText("Bonjour Camille");
  expect(await page.evaluate(() => sessionStorage.getItem("restored"))).toBe("/apps/signal");
  expect(state.frames).toEqual([{ revisionId: "current" }, { revisionId: "next" }]);
  await expect(page.getByRole("banner")).toHaveCount(0);
  await page.evaluate(() => history.forward());
  await expect(page.getByRole("button", { name: "Compte de Camille" })).toBeVisible();
  state.user = null;
  await page.evaluate(() => history.back());
  await expect(page.getByRole("heading", { name: "Se connecter" })).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(state.frames).toHaveLength(2);
});

test("changing accounts while open never forwards the old app's request under the next login", async (t) => {
  const { page, state } = await player(t);
  await page.goto("/apps/signal");
  const output = page.frameLocator("iframe").locator("output");
  await expect(output).toHaveText("Bonjour Lou Bernard");
  state.user = { id: "b", name: "Camille", email: "camille@example.test" };
  state.app.version++;
  state.app.revisionId = "next";
  await page.frames()[1].evaluate(() => {
    window.run();
  });
  await expect(output).toHaveText("Bonjour Camille");
  expect(state.runtime.map((entry) => entry.revisionId)).toEqual(["current", "next"]);
  expect(state.frames).toEqual([{ revisionId: "current" }, { revisionId: "next" }]);
  await expect(page.getByRole("banner")).toHaveCount(0);
});

test("preview connector results stay synthetic and PREVIEW_DENIED never triggers live fallback", async (t) => {
  const { page, state, button } = await player(t, true);
  await page.goto("/apps/signal/preview/proposal");
  await expect(page.frameLocator("iframe").locator("output")).toHaveText("Bonjour Lou Bernard");
  await button("Réduire").click();
  await expect(page.getByText("Données fictives")).toBeVisible();
  const data = {
    count: 1,
    tenders: [
      {
        opportunityId: "demo-01",
        externalId: null,
        title: "Exemple fictif",
        buyer: null,
        deadline: null,
        daysLeft: null,
      },
    ],
  };
  const calls = [];
  await page.route("**/api/apps/signal/runtime", (route) => {
    const request = route.request();
    const { revisionId, request: operation } = request.postDataJSON();
    calls.push({
      revisionId,
      environment: request.headers()["x-milk-environment"],
      op: operation.op,
      args: operation.args,
    });
    const result =
      calls.length === 1
        ? { ok: true, data }
        : { ok: false, error: { code: "PREVIEW_DENIED", message: "Indisponible" } };
    return route.fulfill({ json: { id: operation.id, ...result } });
  });
  const query = () =>
    page
      .frames()[1]
      .evaluate(() =>
        milk.connections.appels.crispy_find_tenders({ deadline_within_days: 7 }).catch((error) => error.code),
      );
  expect(await query()).toEqual(data);
  expect(await query()).toBe("PREVIEW_DENIED");
  const expected = {
    revisionId: "proposal",
    environment: "preview",
    op: "connections.call",
    args: { alias: "appels", tool: "crispy_find_tenders", input: { deadline_within_days: 7 } },
  };
  expect(calls).toEqual([expected, expected]);
  expect(state.requests).not.toContain("/api/connections");
  expect(state.frames).toEqual([{ revisionId: "proposal" }]);
});

test("a session switch during the me response cannot run a call as the next actor", async (t) => {
  const { page, state } = await player(t);
  await page.goto("/apps/signal");
  await expect(page.frameLocator("iframe").locator("output")).toHaveText("Bonjour Lou Bernard");
  await page.route(
    "**/api/me",
    (route) => {
      // The check saw the previous session. A different login is current by the runtime POST.
      const user = state.user;
      state.user = { id: "b", name: "Camille", email: "camille@example.test" };
      return route.fulfill({ json: { user, isAdmin: false } });
    },
    { times: 1 },
  );
  const posted = page.waitForResponse("**/api/apps/signal/runtime");
  await page.frames()[1].evaluate(() => {
    window.run();
  });
  const response = await posted;
  expect(response.request().headers()["x-milk-actor"]).toBe("a");
  expect(response.status()).toBe(409);
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(state.runtime).toHaveLength(1);
  expect(await page.evaluate(() => window.shutdowns)).toEqual([{ type: "milk:disconnect", v: 1 }]);
});

test("focus and visibility tolerate transient failures but close on confirmed session loss", async (t) => {
  const { page, state } = await player(t);
  await page.goto("/apps/signal");
  const output = page.frameLocator("iframe").locator("output");
  await expect(output).toHaveText("Bonjour Lou Bernard");
  const frame = page.frames()[1];
  await page.route(
    "**/api/me",
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: "UNAVAILABLE", message: "Service indisponible." } },
      }),
    { times: 2 },
  );
  const unavailable = page.waitForResponse("**/api/me");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  expect((await unavailable).status()).toBe(503);
  await frame.evaluate(() => window.run());
  await expect(output).toHaveText("UNAVAILABLE");
  expect(state.runtime).toHaveLength(1);

  await page.route("**/api/me", (route) => route.abort("timedout"), { times: 1 });
  const failed = page.waitForEvent("requestfailed", (req) => req.url().endsWith("/api/me"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await failed;
  await frame.evaluate(() => window.run());
  await expect(output).toHaveText("Bonjour Lou Bernard");
  expect(state.frames).toHaveLength(1);
  expect(await page.evaluate(() => window.shutdowns)).toEqual([]);

  state.user = null;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("alert")).toContainText("Session expirée");
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(await page.evaluate(() => window.shutdowns)).toHaveLength(1);
});
