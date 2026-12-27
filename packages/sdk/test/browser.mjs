// Run from the repository root after building dist/sdk.js.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium } from "playwright";

// Opaque iframe requests can bypass Playwright route interception.
const html = await readFile("packages/sdk/test/frame.html");
const sdk = await readFile("dist/sdk.js");
const server = createServer((req, res) => {
  if (req.url === "/")
    res.writeHead(200, { "Content-Type": "text/html" }).end(html);
  else if (req.url === "/sdk.js")
    res.writeHead(200, { "Content-Type": "text/javascript" }).end(sdk);
  else res.writeHead(404).end();
});
let browser;
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await chromium.launch({
    chromiumSandbox: true,
    executablePath: process.argv[2],
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(
    () => document.querySelector("output").value === "Passed",
    null,
    { timeout: 6000 },
  );
  // Wait beyond a retry interval to catch stray ready messages.
  await page.waitForTimeout(700);
  assert.equal(await page.textContent("output"), "Passed");
  assert.deepEqual(errors, []);
  console.log("Chromium", browser.version(), "sandboxed iframe passed");
} finally {
  server.close();
  await browser?.close();
}
