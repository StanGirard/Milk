import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify, stripVTControlCharacters } from "node:util";
import { serve } from "@hono/node-server";
import { terminal } from "../../packages/cli/src/display.js";
import { listBlocks } from "../../packages/kit/src/catalog.js";

const plain = terminal(80, { TERM: "dumb" });
const origin = "https://milk.example";
const app = { slug: "sales", version: 4, revisionId: "draft-5", origin };
const stableUrl = origin + "/apps/sales";
const instant = "2026-03-21T11:00:00.000Z";
const hidden = "synthetic-private-data";
const summary = { ...app, name: "Sales", description: hidden, role: "owner" as const, public: true, passwordProtected: true,
  url: stableUrl, ownerName: hidden, favorite: false, updatedAt: instant };

test("shared links retain their public version hint while protected links show only access settings", () => {
  const info = { ...app, url: stableUrl, settings: origin + "/studio/sales#acces", alias: "https://sales.example.org", next: "Open the link." };
  const shared = plain.share({ ...info, access: "public", freshUrl: stableUrl + "?v=4",
    card: { title: "Sales", description: "Sales report", image: origin + "/share/sales/a.png", artwork: "custom" } });
  assert.match(shared, /Fresh link +https:\/\/milk\.example\/apps\/sales\?v=4/);
  assert.match(shared, /Domain +https:\/\/sales\.example\.org/);
  assert.match(shared, /Description +Sales report/);
  const protectedLink = plain.share({ ...info, access: "password", card: null });
  assert.match(protectedLink, /Settings +https:\/\/milk\.example\/studio\/sales#acces/);
  assert.doesNotMatch(protectedLink, /Image|Title|Fresh link/);
  assert.ok(!plain.error("ERROR", stableUrl + "?v=4&token=" + hidden).includes(hidden));
});

test("terminal tables bound long fields and reject control sequences, link credentials and secrets", () => {
  const name = "海".repeat(12) + "\x1b[2J\x1b]8;;https://unsafe.example\x07\nfake\rvalue\u202e";
  const report = { origin, apps: [{ ...summary, name }, { ...summary, name: "password=" + hidden }] };
  const clean = plain.apps(report);
  assert.match(clean, /Protected/);
  assert.match(clean, /milk checkout sales/);
  assert.match(clean, /\[redacted\]/);
  assert.doesNotMatch(clean, /synthetic-private-data|unsafe\.example|[\x00-\x09\x0b-\x1f\x7f-\x9f\u202e]/);
  assert.equal(terminal(80, { TERM: "xterm", NO_COLOR: "" }).apps(report), clean);
  assert.equal(stripVTControlCharacters(terminal(80, { TERM: "xterm" }).apps(report)), clean);
  const narrow = terminal(40, { TERM: "dumb" }).apps({ origin, apps: [{ ...summary, slug: "s".repeat(63) }] });
  assert.match(narrow, /…/);
  assert.ok(narrow.split("\n").filter(line => line.includes("Protected") || line.startsWith("ss")).every(line => line.length <= 40));
  for (const value of ["Bearer " + hidden, "https://u:" + hidden + "@example.org", "https://x.example/key?value=" + hidden]) {
    assert.ok(!plain.error("ERROR", value).includes(hidden));
  }
});

test("draft, activation and rollback show stable addresses, pauses and the checkout constraint", () => {
  const published = { ...app, stableUrl, url: stableUrl, needsCheckout: false, changes: [hidden] };
  const draft = plain.deploy({ ...published, preview: true, warnings: [], excluded: [], diagnostics: [], testJobs: "review" });
  assert.match(draft, /Draft saved/);
  assert.match(draft, /Live +https:\/\/milk.example\/apps\/sales\n/);
  assert.match(draft, /Preview +https:\/\/milk.example\/apps\/sales\/preview\/draft-5/);
  assert.match(draft, /milk promote draft-5 if approved/);
  const schedule = { name: "export", enabled: true, nextRun: instant, reason: "started" as const };
  const live = plain.promote({ ...published, preview: false, schedules: [schedule] });
  assert.match(live, /Published · v4/);
  assert.match(live, /milk jobs sales --verify --if-version 4/);
  const paused = plain.rollback({ ...published, preview: false, needsCheckout: true, schedules: [
    { ...schedule, name: "invoices", reason: "confirm_post", enabled: false, nextRun: null },
  ] });
  assert.match(paused, /Restored · v4/);
  assert.match(paused, /invoices +paused/);
  assert.match(paused, /Review external POST effects/);
  assert.match(paused, /milk checkout sales --into sales-live/);
  assert.ok(![live, paused, draft].join("").includes(hidden));
  const invalid = plain.promote({ ...published, preview: true, revisionId: "value && echo " + hidden });
  assert.ok(!invalid.includes(hidden) && !invalid.includes("milk promote"));
});

test("advisory tests explain mappings, limits and uncertain outcomes without samples, paths outside mappings or scripts", () => {
  const testResult = { name: "sync", status: "failed", durationMs: 123, result: { ok: false as const,
    error: "JOB_FIELDS" as const, detail: { path: "data.0.value", column: "price", expected: "number" as const, actual: "text" as const },
    excerpt: [{ path: hidden, kind: "text" as const }] }, target: { method: "POST", url: hidden }, stamp: hidden };
  const output = plain.jobs({ ...app, test: testResult, draft: true });
  assert.match(output, /sync +failed +123 ms/);
  assert.match(output, /data\.0\.value → price expected number, received text/);
  assert.ok(output.includes("/studio/sales?revision=draft-5#taches"));
  assert.ok(!output.includes(hidden));
  const batch = plain.jobs({ ...app, persisted: false, tests: [
    { name: "invoices", status: "failed", result: { ok: false, error: "JOB_SIZE", size: { bytes: 71320, limit: 65536 } } },
    { name: "custom", status: "unknown", result: { ok: false, error: "JOB_OUTCOME_UNKNOWN" } },
    { name: "send", status: "skipped", reason: "confirm_post" },
    { name: "broken", status: "failed", result: { ok: false, error: "JOB_SCRIPT", fault: { line: 12, type: "TypeError" } } },
  ] });
  assert.match(batch, /71320 B > 65536 B \(64 KiB\)/);
  assert.match(batch, /TypeError at script line 12/);
  assert.match(batch, /send +skipped +— +review POST/);
  assert.match(batch, /Check the provider before retrying/);
});

test("scheduled results distinguish the live revision from a manual run and zero rows from a missing count", () => {
  const definition = { cron: "0 * * * *", action: { type: "script" as const, table: "history", code: hidden } };
  const run = { id: hidden, name: "sync", scheduledAt: instant, startedAt: instant, version: 4, trigger: "schedule" as const,
    rows: 1, durationMs: 10, error: null };
  const output = plain.jobs({ ...app, draft: false, tests: [], jobs: [{ name: "sync", definition, enabled: true, nextRun: instant }],
    recentRuns: [{ ...run, trigger: "manual", error: "JOB_SIZE" }, { ...run, version: 3, error: "JOB_AUTH" }, run],
    actions: [], missing: [], advisory: true, studio: hidden, connections: hidden, secrets: hidden, next: hidden });
  assert.match(output, /sync +active +— +1 row/);
  assert.match(output, /Cron +0 \* \* \* \* · UTC/);
  assert.doesNotMatch(output, /JOB_SIZE|JOB_AUTH|synthetic-private-data/);
  const withHealth = (resumed: boolean) => plain.jobs({ ...app, draft: false, tests: [], jobs: [
    { name: "sync", definition, enabled: true, nextRun: instant }], recentRuns: resumed ? [run] : [],
    health: { version: 4, revisionId: app.revisionId, checkedAt: instant, sources: [
      { name: "sync", expected: true, status: resumed ? "pending" : "passed",
        lastScheduled: resumed ? null : run, lastSuccessAt: instant },
    ] }, actions: [], missing: [], advisory: true, studio: hidden, connections: hidden, secrets: hidden, next: hidden });
  assert.match(withHealth(false), /sync +active +— +1 row/);
  assert.match(withHealth(true), /0\/1 expected sources up to date · sync \(pending\)/);
  assert.doesNotMatch(withHealth(true), /1 row/);
  const items = { table: "history", nextRun: instant, lastScheduled: run };
  const checked = plain.jobs({ ...app, verified: false, checkedAt: instant, studio: hidden,
    coverage: { expected: 3, passed: 0, missing: ["omitted"] },
    summary: { active: 2, passed: 0, pending: 0, paused: 1, unscheduled: 0, stale: 0, failed: 0, denied: 1, unknown: 0, empty: 1 },
    jobs: [
      { ...items, name: "denied", status: "denied", countStatus: "denied", tableRows: null },
      { ...items, name: "empty", status: "empty", countStatus: "ok", tableRows: 0 },
      { ...items, name: "paused", status: "paused", countStatus: "unknown", tableRows: null, lastScheduled: null },
    ] });
  assert.match(checked, /0\/2 passed · 1 paused/);
  assert.match(checked, /0\/3 expected sources up to date/);
  assert.match(checked, /Missing jobs +omitted/);
  assert.match(checked, /denied +denied +1 +history +denied/);
  assert.match(checked, /empty +empty +1 +history +0/);
  assert.ok(!checked.includes(hidden));
});

test("the CLI formats an actual PTY while preserving JSON through pipes and --json", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "milk-terminal-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  let override = {};
  const server = serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/api/apps/sales/job-tests/other-draft" && request.method === "GET" && !request.headers.has("X-Milk-Job-Intent")) {
      return Response.json({ revisionId: "other-draft", version: 4, tests: [
        { name: "daily", status: "failed", result: { ok: false, error: "JOB_ACCESS" },
          stamp: "b".repeat(64), target: { method: "POST", url: hidden, stream: false } },
      ] });
    }
    if (path === "/api/apps/sales/review/other-draft") {
      return Response.json({ revisionId: "other-draft", state: "draft", version: 4, baseVersion: 4, codeValid: true,
        canApprove: true, canPublish: false, otherDrafts: 0, audience: 1, organization: false, email: "off", storage: "off",
        changes: ["+ api stats"], schema: null, preview: { openedAt: null, readyAt: null, usedAt: null },
        actions: [{ name: "stats", status: "denied", fixture: "ready", label: hidden }],
        jobs: [{ name: "daily", status: "start", after: { cron: "0 9 * * *",
          action: { type: "script", table: "history", code: hidden } } }],
        diagnostics: [{ severity: "warning", code: "MISSING_SDK", file: "index.html", line: 1, message: "Load the SDK" }],
        studioUrl: new URL(request.url).origin + "/studio/sales?revision=other-draft", ...override });
    }
    if (path === "/api/apps/sales") {
      const { origin, url, ...detail } = summary;
      return Response.json({ ...detail, database: "disabled", tables: [], connections: [], members: [], revisions: [
        { id: "history-3", createdAt: instant, authorName: hidden, baseVersion: 2, preview: false, changes: [hidden] },
        { id: "other-draft", createdAt: instant, authorName: hidden, baseVersion: 4, preview: true, changes: [] },
      ] });
    }
    return Response.json({ error: { code: "NOT_FOUND", message: hidden } }, { status: 404 });
  } });
  await once(server, "listening");
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const env = { PATH: process.env.PATH, HOME: cwd, TERM: "xterm-256color", MILK_ORIGIN: origin, MILK_TOKEN: randomUUID(),
    NODE: process.execPath, TSX: import.meta.resolve("tsx"), CLI: resolve("packages/cli/src/index.ts") };
  mkdirSync(join(cwd, ".milk"));
  mkdirSync(join(cwd, "web"));
  writeFileSync(join(cwd, ".milk/link.json"), JSON.stringify({
    origin, slug: "sales", base: { version: 4, revisionId: app.revisionId, previewId: "change-1" },
  }), { mode: 0o600 });
  writeFileSync(join(cwd, "milk.yaml"), "app: sales\nfrontend: web\n");
  writeFileSync(join(cwd, "web/index.html"), "<!doctype html><title>Hello</title>");
  const exec = promisify(execFile);
  async function pty(command: string, extra: NodeJS.ProcessEnv = {}) {
    const call = exec("script", ["-qec", 'stty cols 76 && exec "$NODE" --import "$TSX" "$CLI" ' + command, "/dev/null"],
      { cwd, env: { ...env, ...extra }, timeout: 15_000 });
    call.child.stdin!.end();
    return (await call).stdout.replaceAll("\r\n", "\n");
  }
  const query = ["--import", env.TSX, env.CLI, "blocks", "metric"];
  const redirected = await exec(env.NODE, query, { cwd, env });
  assert.equal(redirected.stdout, JSON.stringify(listBlocks(["metric"]), null, 2) + "\n");
  assert.equal(await pty("blocks metric --json"), JSON.stringify(listBlocks(["metric"])) + "\n");
  const catalog = await pty("blocks metric");
  assert.ok(catalog.includes("\x1b["));
  assert.match(stripVTControlCharacters(catalog), /<milk-metric/);
  assert.equal(await pty("blocks metric", { NO_COLOR: "1" }), stripVTControlCharacters(catalog));
  const state = await pty("status", { TERM: "dumb" });
  assert.match(state, /Protected · owner/);
  assert.ok(state.includes(origin + "/apps/sales/preview/change-1"));
  assert.ok(state.includes(origin + "/apps/sales/preview/other-draft"));
  assert.match(state, /History +history-3/);
  assert.match(state, /Missing +checks/);
  assert.ok(!state.includes(hidden) && !state.includes("\x1b"));
  const preview = origin + "/apps/sales/preview/other-draft";
  const review = origin + "/studio/sales?revision=other-draft";
  const remote = await pty("status " + preview, { TERM: "dumb" });
  assert.match(remote, /Draft · based on v4/);
  assert.ok(remote.includes(review));
  assert.ok(remote.includes("milk checkout " + preview + " --if-revision other-draft"));
  assert.match(remote, /Checks +blocked/);
  assert.match(remote, /Access +Review stats/);
  assert.match(remote, /daily +failed +JOB_ACCESS/);
  assert.doesNotMatch(remote, /change-1|synthetic-private-data|milk promote/);
  const json = await pty("status " + preview + " --json");
  assert.equal(json.trim().split("\n").length, 1);
  assert.ok(!json.includes(hidden));
  assert.deepEqual(JSON.parse(json).jobTests, { revisionId: "other-draft", version: 4, advisory: true,
    tests: [{ name: "daily", status: "failed", error: "JOB_ACCESS" }] });
  assert.deepEqual(JSON.parse(json).summary, { errors: 0, warnings: 1, blockedActions: ["stats"], blockedExchanges: [] });
  for (const [change, code] of [
    [{ version: 5 }, "VERSION_CONFLICT"], [{ baseVersion: 3 }, "VERSION_CONFLICT"],
    [{ revisionId: "change-1" }, "VERSION_CONFLICT"], [{ state: "live" }, "VERSION_CONFLICT"],
    [{ studioUrl: review + "&token=" + hidden }, "BAD_RESPONSE"],
    [{ studioUrl: "https://other.example/studio/sales?revision=other-draft" }, "BAD_RESPONSE"],
  ] as const) {
    override = change;
    const result = await exec(env.NODE, ["--import", env.TSX, env.CLI, "status", preview, "--json"], { cwd, env })
      .catch((e: { stdout: string; stderr: string; code: number }) => e);
    assert.ok("code" in result && result.code === 1);
    assert.equal(result.stderr, "");
    assert.ok(!result.stdout.includes(hidden));
    assert.equal(JSON.parse(result.stdout).error.code, code);
  }
  assert.match(await pty("check", { TERM: "dumb" }), /Checks · passed/);
  assert.match(await pty("deploy --dry-run", { TERM: "dumb" }), /Dry run · passed/);
});
