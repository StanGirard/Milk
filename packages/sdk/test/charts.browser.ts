import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import type { PortRequest, PortResponse } from "../../core/src/port.js";

type Player = Window & { collect(request: PortRequest): void; port: MessagePort };

test("mobile charts share one watch, age in place and discard all readings on access loss", async t => {
  const { outputFiles } = await build({ entryPoints: ["packages/sdk/src/index.ts"], platform: "browser",
    format: "iife", minify: true, bundle: true, write: false });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 1100 }, hasTouch: true, timezoneId: "Europe/Paris" });
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.clock.install({ time: new Date("2026-03-16T10:29:00Z") });
  await page.clock.pauseAt(new Date("2026-03-16T10:29:10Z"));
  const pending: PortRequest[] = [];
  await page.exposeFunction("collect", (request: PortRequest) => { pending.push(request); });
  await page.setContent('<!doctype html><style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>');
  await page.evaluate(() => {
    const player = window as unknown as Player;
    window.addEventListener("message", event => {
      if (event.data?.type !== "milk:ready") return;
      const { port1, port2 } = new MessageChannel();
      player.port = port1;
      port1.onmessage = ({ data }) => player.collect(data);
      document.querySelector("iframe")!.contentWindow!.postMessage({ type: "milk:connect", v: 1 }, "*", [port2]);
    }, { once: true });
  });
  const frame = page.frames()[1];
  await frame.setContent(`<!doctype html><style>body{margin:0;font:14px system-ui}</style>
    <milk-metric table="history" job="sync_stats" column="visitors" operation="latest" compare stale-after="90"></milk-metric>
    <milk-trend table="history" job="sync_stats" column="visitors" points="2" freshness="90"></milk-trend>
    <milk-trend table="history" job="empty" column="visitors" period="7d" operation="sum" live="false"></milk-trend>`);
  await frame.addScriptTag({ content: outputFiles[0].text });
  async function take(mode: "watch" | "points" | "daily" | "metric" | "select") {
    const match = (r: PortRequest) => mode === "watch" ? r.op === "db.watch" :
      r.op === "db.query" && (mode === "select" ? r.args.action === "select" : r.args.series?.mode === mode);
    await expect.poll(() => pending.some(match), { message: "Expected a " + mode + " request" }).toBe(true);
    return pending.splice(pending.findIndex(match), 1)[0];
  }
  const send = (reply: PortResponse) => page.evaluate(message => (window as unknown as Player).port.postMessage(message), reply as unknown);
  const metric = frame.locator("milk-metric");
  const trend = frame.locator("milk-trend").first();
  const daily = frame.locator("milk-trend").last();
  const first = await take("watch");
  const empty = await take("daily");
  assert.deepEqual(empty.args, { action: "series", table: "history", series: {
    mode: "daily", operation: "sum", column: "visitors", job: "empty", days: 7,
  } });
  await send({ id: empty.id, ok: true, data: [] });
  await expect(daily.locator("output")).toHaveText("Aucun relevé sur cette période.");
  assert.deepEqual(pending, []);
  await send({ id: first.id, ok: true, data: { cursor: "0" } });
  const readings = [
    { bucket: 0, created_at: "2026-03-16T09:00:00.000Z", value: 783 },
    { bucket: 1, created_at: "2026-03-16T08:00:00.000Z", value: 425 },
  ];
  for (const mode of ["points", "metric"] as const) {
    const request = await take(mode);
    assert.deepEqual(request.args, { action: "series", table: "history", series: {
      mode, operation: "latest", column: "visitors", job: "sync_stats", ...(mode === "metric" ? { compare: true } : { points: 2 }),
    } });
    await send({ id: request.id, ok: true, data: readings });
  }
  await expect(metric.locator("small")).toContainText("425");
  await expect(trend.getByRole("slider")).toHaveAttribute("aria-valuetext", /783/);
  await expect(trend.locator("tbody tr").first()).toContainText("783");
  for (const block of [metric, trend]) {
    await expect(block.locator("time")).toHaveAttribute("datetime", readings[0].created_at);
    await expect(block.locator("time")).not.toContainText("Données anciennes");
  }
  assert.deepEqual(pending, []);
  // No writes or refresh clicks. The open page crosses 90 minutes.
  await page.clock.fastForward(50001);
  for (const block of [metric, trend]) {
    await expect(block.locator("time[data-stale]")).toContainText("Données anciennes");
    assert.ok(await block.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  }
  await expect(trend.getByRole("slider")).toHaveAttribute("aria-valuetext", /Données anciennes/);
  const update = await take("watch");
  assert.deepEqual(pending, []);
  await send({ id: update.id, ok: true, data: { cursor: "00000000-0000-4000-8000-000000000001" } });
  const fresh = { bucket: 0, created_at: "2026-03-16T10:30:00.000Z", value: 0 };
  for (const mode of ["points", "metric"] as const) {
    const request = await take(mode);
    await send({ id: request.id, ok: true, data: [fresh, { ...readings[0], bucket: 1 }] });
  }
  for (const block of [metric, trend]) {
    await expect(block.locator("strong")).toHaveText("0");
    await expect(block.locator("time")).toHaveAttribute("datetime", fresh.created_at);
    await expect(block.locator("time[data-stale]")).toHaveCount(0);
  }
  await page.clock.fastForward(150);
  const watch = await take("watch");
  await daily.evaluate(el => el.setAttribute("job", "sync_stats"));
  const changed = await take("daily");
  assert.ok(changed.op === "db.query" && changed.args.series?.job === "sync_stats");
  await send({ id: changed.id, ok: true, data: [{ bucket: 1, created_at: "2026-03-15T08:00:00.000Z", value: 24 }] });
  await expect(daily.locator("strong")).toHaveText("24");
  await expect(daily.locator("time")).toContainText("UTC");
  await daily.getByRole("button", { name: "Actualiser" }).dispatchEvent("click");
  await send({ id: (await take("daily")).id, ok: false, error: { code: "UNAVAILABLE", message: "private details" } });
  await expect(daily.locator("output[data-error]")).toHaveText("Lecture impossible. Réessayez.");
  await expect(daily.locator("strong")).toHaveText("—");
  await expect(daily.locator("time")).toBeEmpty();
  await expect(metric.locator("strong")).toHaveText("0");
  await daily.evaluate(el => {
    for (const attr of ["job", "operation", "period"]) el.removeAttribute(attr);
    el.setAttribute("points", "2");
  });
  const plain = await take("select");
  assert.ok(plain.op === "db.query");
  assert.deepEqual(plain.args.page, { offset: 0, limit: 2, order: [{ column: "created_at", ascending: false }] });
  assert.equal(plain.args.filters, undefined);
  await send({ id: plain.id, ok: true, data: [
    { visitors: null, created_at: fresh.created_at }, { visitors: 37, created_at: readings[0].created_at },
  ] });
  await expect(daily.locator("strong")).toHaveText("37");

  // A read started before the lost grant must not repopulate the plot.
  await trend.getByRole("button", { name: "Actualiser" }).dispatchEvent("click");
  const late = await take("points");
  await send({ id: watch.id, ok: false, error: { code: "FORBIDDEN", message: "private details" } });
  for (const block of [metric, trend, daily]) await expect(block.locator("output")).toHaveText("Ces données sont privées.");
  await send({ id: late.id, ok: true, data: readings });
  await page.clock.fastForward(6000000);
  for (const block of [metric, trend, daily]) {
    await expect(block.locator("strong")).toHaveText("—");
    await expect(block.locator("time")).toBeEmpty();
    await expect(block.locator("[datetime], [data-stale], [aria-valuetext], [aria-valuemax], tbody tr, polyline")).toHaveCount(0);
    await expect(block.locator("summary")).toBeEmpty();
    await expect(block).not.toContainText(/425|783|private details/);
  }
  assert.deepEqual(pending, []);
  assert.deepEqual(errors, []);
});
