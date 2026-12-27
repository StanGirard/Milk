import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { installation, random } from "../tests/composition/installation.mjs";

function project(root) {
  const dir = join(root, "notes");
  mkdirSync(dir);
  mkdirSync(join(dir, "milk"));
  mkdirSync(join(dir, "web"));
  const write = (path, value) => writeFileSync(join(dir, path), JSON.stringify(value));
  write("milk.yaml", {
    app: "notes", frontend: "web",
    services: { database: { schema: "milk/schema.yaml", seed: "milk/seed.json" } },
    connections: { crispy: { connector: "crispy@1", identity: "viewer", allow: ["crispy_find_tenders"] } },
  });
  write("milk/schema.yaml", { tables: { notes: { visibility: "personal", columns: { body: "text" } } } });
  write("milk/seed.json", { notes: [{ body: "sample" }] });
  write("milk/fixtures.json", { crispy: { crispy_find_tenders: { count: 0, tenders: [] } } });
  writeFileSync(join(dir, "web/index.html"), `<!doctype html><main></main><script src="/sdk.js"></script>
    <script>milk.auth.getUser().then(user => document.querySelector("main").textContent = user.name)</script>`);
  return dir;
}

async function browserJourney(origin, email, password) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(origin + "/login");
    await page.locator('[name="email"]').fill(email);
    await page.locator('[name="password"]').fill(password);
    await page.locator('form button.primary').click();
    await page.waitForURL(origin + "/");
    await page.goto(origin + "/apps/notes");
    await page.frameLocator("iframe").getByText("Owner", { exact: true }).waitFor();
    await page.goto(origin + "/registry/");
    await page.getByRole("heading", { name: "Tableau de bord" }).first().waitFor();
  } catch {
    // Playwright diagnostics can include credentials and private frame URLs.
    throw new Error("Browser journey failed at " + new URL(browser.contexts()[0].pages()[0].url()).pathname);
  } finally {
    await browser.close();
  }
}

test("isolated Milk installation from bootstrap through rollback and restart", async t => {
  const { origin, root, cli, bootstrap, restart, stopDatabase } = await installation(t);
  const request = (path, options) => fetch(origin + path, {
    signal: AbortSignal.timeout(10000), redirect: "error", ...options,
  });
  async function api(path, headers = {}, body, status = 200, method = body ? "POST" : "GET") {
    const response = await request("/api/" + path, {
      method, body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers },
    });
    assert.equal(response.status, status, method + " " + path);
    assert.ok(!response.headers.has("access-control-allow-origin"));
    assert.match(response.headers.get("cache-control"), /no-store/);
    const json = await response.json();
    if (status >= 400) assert.ok(json.error.code && json.error.message);
    const cookie = response.headers.getSetCookie().map(item => item.split(";")[0]).join("; ");
    return { json, session: { origin, cookie } };
  }
  assert.equal((await request("/healthz")).status, 200);
  await api("auth/sign-up/email", { origin }, {}, 404);
  await api("me", { origin: "null" }, undefined, 403);
  await api("join", {}, {}, 403);
  await api("join", { origin: origin + ".invalid" }, {}, 403);
  await api("join", { origin }, { name: "x".repeat(65536) }, 413);
  const email = "owner@example.org";
  const password = random();
  const account = { name: "Owner", email, password, token: bootstrap };
  const { session: owner, json: admin } = await api("join", { origin }, account);
  assert.ok(admin.isAdmin && owner.cookie);
  await api("join", { origin }, { ...account, email: "other@example.org" }, 401);
  assert.deepEqual((await api("apps", owner)).json.apps, []);
  const { json: key } = await api("tokens", owner, { name: "Smoke" });
  const bearer = { authorization: "Bearer " + key.token };
  await api("me", { ...bearer, origin }, undefined, 403);
  await api("me", { ...bearer, cookie: owner.cookie }, undefined, 403);
  const dir = project(root);
  const live = cli(dir, key.token, "deploy");
  assert.equal(live.url, origin + "/apps/notes");
  assert.equal(live.version, 1);
  await browserJourney(origin, email, password);
  for (const [path, file] of [
    ["/registry/", "web/registry/index.html"], ["/r/registry.json", "registry/registry.json"],
    ["/sdk.js", "sdk.js"], ["/downloads/milk-cli.tgz", "milk-cli.tgz"],
  ]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), path === "/sdk.js" ? "*" : null);
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(readFileSync("dist/" + file)));
  }

  const invite = (await api("invites", owner, {})).json;
  const { session: viewer, json: member } = await api("join", { origin }, {
    name: "Viewer", email: "viewer@example.org", password: random(), token: invite.token,
  });
  const grant = "apps/notes/members/" + member.user.id;
  await api("apps/notes", viewer, undefined, 404);
  await api(grant, owner, { role: "viewer" }, 200, "PUT");
  await api("apps/notes/checkout", viewer, undefined, 403);
  const frame = async (actor, revision, status = 200) =>
    (await api("apps/notes/frame", actor, { revisionId: revision.revisionId }, status)).json.url;
  const url = await frame(viewer, live);
  assert.ok(url.startsWith(origin + "/_milk/"));
  const asset = await request(new URL(url).pathname, { headers: { origin: "null" } });
  assert.equal(asset.headers.get("access-control-allow-origin"), "*");
  assert.match(asset.headers.get("content-security-policy"), /sandbox allow-scripts/);
  assert.match(asset.headers.get("content-type"), /^text\/html/);
  async function runtime(actor, revision, op, args) {
    return (await api("apps/notes/runtime", actor, {
      revisionId: revision.revisionId, request: { id: "1", op, args },
    })).json;
  }
  async function notes(actor, revision, action = "select", input = {}) {
    const result = await runtime(actor, revision, "db.query", { table: "notes", action, ...input });
    assert.ok(result.ok, result.error?.code);
    return result.data;
  }
  assert.deepEqual(await notes(owner, live), []);
  const [row] = await notes(owner, live, "insert", { values: { body: "private" } });
  assert.equal(row.user_id, admin.user.id);
  assert.deepEqual(await notes(viewer, live), []);
  const filters = [{ column: "id", value: row.id }];
  assert.deepEqual(await notes(viewer, live, "delete", { filters }), []);
  const updated = await notes(owner, live, "update", { filters, values: { body: "saved" } });
  assert.equal(updated[0].body, "saved");

  cli(root, key.token, "checkout", live.url, "--into", "review");
  const review = join(root, "review");
  writeFileSync(join(review, "web/index.html"), "<main>Données fictives</main>");
  const draft = cli(review, key.token, "deploy", "--preview");
  await frame(viewer, draft, 403);
  assert.equal((await notes(owner, draft))[0].body, "sample");
  const crispy = revision => runtime(owner, revision, "connections.call", {
    alias: "crispy", tool: "crispy_find_tenders", input: { deadline_within_days: 7 },
  });
  assert.deepEqual((await crispy(draft)).data, { count: 0, tenders: [] });
  const promoted = cli(review, key.token, "promote", draft.revisionId);
  assert.equal(promoted.version, 2);
  assert.equal((await crispy(promoted)).error.code, "DISCONNECTED");
  assert.deepEqual(await notes(owner, promoted), updated);
  const rolled = cli(review, key.token, "rollback", live.revisionId);
  assert.equal(rolled.version, 3);
  await frame(owner, draft, 409);
  const activeUrl = await frame(viewer, rolled);
  await api(grant, owner, {}, 200, "DELETE");
  assert.equal((await request(new URL(activeUrl).pathname)).status, 404);
  await frame(viewer, rolled, 404);
  await api("tokens/" + key.id, owner, {}, 200, "DELETE");
  await api("me", bearer, undefined, 401);

  await restart();
  assert.deepEqual(await notes(owner, rolled), updated);
  assert.equal((await notes(owner, rolled, "delete", { filters })).length, 1);
  assert.deepEqual(await notes(owner, rolled), []);
  stopDatabase();
  assert.equal((await request("/healthz")).status, 503);
});
