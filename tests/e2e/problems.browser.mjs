import assert from "node:assert/strict";
import { test } from "node:test";
import * as playwright from "@playwright/test";
import { installation, random } from "../composition/installation.mjs";

const { expect } = playwright;
const engines = (process.env.MILK_ENGINES ?? "chromium,firefox").split(",");

test("an agent reads the errors its app raised in a person's browser", async t => {
  const { origin, bootstrap } = await installation(t);
  const post = async (path, body, headers) => {
    const response = await fetch(origin + path, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, path);
    return response;
  };
  const password = random();
  const joined = await post("/api/join", { token: bootstrap, name: "Camille", email: "camille@example.org", password }, { origin });
  const cookie = joined.headers.getSetCookie().map(item => item.split(";")[0]).join("; ");
  const { token } = await (await post("/api/tokens", { name: "Agent" }, { origin, cookie })).json();
  async function call(name, args) {
    const response = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      { authorization: "Bearer " + token, accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" });
    const { result } = await response.json();
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  }

  for (const engine of engines) {
    await t.test(engine, async t => {
      const slug = "prets-" + engine;
      await call("create_app", { slug, name: "Prêts", files: Object.entries({
        "milk/schema.yaml": "tables:\n  loans:\n    visibility: team\n    columns: { item: text }\n",
        "web/index.html": `<!doctype html><html lang="fr"><head><title>Prêts</title><script src="/sdk.js"></script></head><h1>Prêts</h1>
          <form><input name="item" aria-label="Objet"></form><button type="button">Noter</button><output></output>
          <img src="./missing.png" alt="">
          <script type="module" src="./app.js"></script></html>`,
        "web/app.js": `const fields = document.querySelector("form").elements;
document.querySelector("button").onclick = () => fields.item.focus();
const { error } = await window.milk.from("loans").select("borrower");
document.querySelector("output").textContent = error.code;
// A dynamic load is only visible at runtime.
const chart = document.createElement("script"); chart.src = "https://cdn.example/chart.js"; document.head.append(chart);`,
      }).map(([path, content]) => ({ path, content })) });
      const browser = await playwright[engine].launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ baseURL: origin });
      await page.goto("/");
      await page.locator("[name=email]").fill("camille@example.org");
      await page.locator("[name=password]").fill(password);
      await page.getByRole("button", { name: "Se connecter", exact: true }).click();
      await expect(page.getByRole("link", { name: /Prêts/ }).first()).toBeVisible();
      await page.goto("/apps/" + slug);
      const frame = page.frameLocator("iframe");
      await expect(frame.locator("output")).toHaveText("INVALID_DATA");
      await frame.getByRole("button", { name: "Noter" }).click();

      const expected = [/item\.focus is not a function/, /^Cannot load missing\.png$/,
        /^Blocked by the Milk sandbox: script-src-elem https:\/\/cdn\.example/, /^Database select on "loans" rejected: INVALID_DATA$/];
      await expect.poll(async () => {
        const { problems } = await call("get_app", { slug });
        return expected.filter(text => problems.some(item => text.test(item.message))).length;
      }).toBe(expected.length);
      const { problems } = await call("get_app", { slug });
      const crash = problems.find(item => expected[0].test(item.message));
      assert.deepEqual([crash.file, crash.line, crash.count], ["app.js", 2, 1]);
      assert.doesNotMatch(JSON.stringify(problems), /_milk|camille/i);
    });
  }
});
