// Run from the repository root after building dist/sdk.js.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({
  chromiumSandbox: true,
  executablePath: process.argv[2],
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({ path: "packages/sdk/test/frame.html" });
    if (path === "/sdk.js") return route.fulfill({ path: "dist/sdk.js" });
    return route.abort();
  });
  await page.goto("http://localhost/");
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
  await browser.close();
}
