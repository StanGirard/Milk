import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium } from "playwright";
import { build } from "vite";
import { encoded, fixture } from "./fixture.js";

async function viteAssets() {
  const root = mkdtempSync(join(tmpdir(), "milk-vite-"));
  try {
    mkdirSync(join(root, "nested"));
    const html = '<!doctype html><script src="/sdk.js"></script><script type="module" src="./entry.js"></script><output>loading</output>';
    writeFileSync(join(root, "index.html"), html);
    writeFileSync(join(root, "nested/index.html"), html.replace("./entry", "../entry"));
    writeFileSync(join(root, "style.css"), "output { color: rgb(3, 20, 90) }");
    writeFileSync(join(root, "chunk.js"), 'export const label = "ready"');
    writeFileSync(join(root, "entry.js"), `
      import "./style.css";
      const { label } = await import("./chunk.js");
      document.body.dataset.state = label;
      const user = await window.milk.auth.getUser();
      document.querySelector("output").textContent = user.name;
    `);
    const result = await build({
      root, configFile: false, base: "./", logLevel: "error",
      build: { write: false, target: "esnext", rollupOptions: {
        input: [join(root, "index.html"), join(root, "nested/index.html")],
      } },
    });
    assert.ok("output" in result);
    return encoded(Object.fromEntries(result.output.map(file =>
      [file.fileName, file.type === "asset" ? file.source : file.code])));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("loopback Chromium loads sandboxed Vite pages, SDK and public builds", async t => {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const { app, owner } = await fixture(t, origin, await viteAssets());
  server.on("request", getRequestListener(app.fetch));

  for (const path of ["/login", "/join", "/tokens", "/members", "/connections",
    "/studio/notes", "/apps/notes", "/apps/notes/preview/preview"]) {
    assert.match(await (await fetch(origin + path)).text(), /<div id="root">/);
  }
  for (const path of ["/r/registry.json?limit=10&offset=0", "/r/brief.json?v=1"]) {
    const res = await fetch(origin + path);
    assert.match(res.headers.get("content-type")!, /application\/json/);
    assert.ok((await res.json()).name);
  }
  for (const path of ["/api/unknown", "/registry/README.md", "/registry/build.mjs",
    "/registry/registry.test.mjs", "/registry/registry.json", "/assets/%2e%2e%2fserver.mjs",
    "/r/%2e%2e%2fpackage.json", "/downloads/server.mjs"]) {
    assert.equal((await fetch(origin + path)).status, 404);
  }

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const asset = await page.goto(origin + "/registry/#brief");
  assert.equal(asset?.status(), 200);
  await page.locator("#view > *").first().waitFor({ timeout: 5000 });
  const cookies = owner.cookie.split("; ").map(pair => {
    const i = pair.indexOf("=");
    return { name: pair.slice(0, i), value: pair.slice(i + 1), url: origin, httpOnly: true };
  });
  await page.context().addCookies(cookies);
  const url = await page.evaluate(async () => {
    const res = await fetch("/api/apps/notes/frame", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: '{"revisionId":"live"}',
    });
    if (!res.ok) throw Error("frame request failed " + res.status);
    return (await res.json()).url as string;
  });
  for (const path of ["index.html", "nested/index.html"]) {
    await page.evaluate(src => {
      document.querySelector("iframe")?.remove();
      const frame = document.createElement("iframe");
      frame.sandbox.add("allow-scripts");
      frame.referrerPolicy = "no-referrer";
      const controller = new AbortController();
      window.addEventListener("message", event => {
        if (event.source !== frame.contentWindow || event.origin !== "null" ||
          event.data?.type !== "milk:ready" || event.data.v !== 1) return;
        controller.abort();
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = async ({ data: request }) => {
          const response = await fetch("/api/apps/notes/runtime", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Milk-Version": "1", "X-Milk-Environment": "production" },
            body: JSON.stringify({ revisionId: "live", request }),
          });
          port1.postMessage(await response.json());
        };
        frame.contentWindow?.postMessage({ type: "milk:connect", v: 1 }, "*", [port2]);
      }, { signal: controller.signal });
      frame.src = src;
      document.body.append(frame);
    }, new URL(path, url).href);
    const output = page.frameLocator("iframe").locator("output");
    await output.filter({ hasText: "owner" }).waitFor({ timeout: 6000 });
    assert.equal(await output.evaluate(node => getComputedStyle(node).color), "rgb(3, 20, 90)");
    assert.equal(await output.evaluate(() => window.origin), "null");
    assert.equal(await output.evaluate(async () => {
      try {
        await fetch("/api/apps/notes/data/notes", { mode: "no-cors" });
        return true;
      } catch { return false; }
    }), false);
    assert.equal(await output.evaluate(() => {
      try { return !!parent.document; } catch { return false; }
    }), false);
  }
  // No iframe sandbox attribute on direct navigation. The response CSP must suffice.
  const direct = await browser.newPage();
  await direct.goto(url);
  await direct.locator("body[data-state=ready]").waitFor({ timeout: 6000 });
  assert.equal(await direct.evaluate(() => window.origin), "null");
  assert.equal(await direct.evaluate(() => {
    try { document.cookie; return true; } catch { return false; }
  }), false);
});
