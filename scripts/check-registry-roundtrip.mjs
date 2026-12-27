import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { installation, random } from "../tests/composition/installation.mjs";
import { install } from "../tests/registry-roundtrip/install.mjs";
import { verifyBrowser } from "../tests/registry-roundtrip/browser.mjs";

function build(dir) {
  cpSync(join(dir, "src"), join(dir, "web"), { recursive: true });
}

test("edit, publish and recover two shadcn blocks without the registry", async t => {
  const server = await installation(t);
  const { root, origin, bootstrap, cli } = server;
  const dir = await install(server);
  t.diagnostic("Search, dry run and add passed. Registry connection refused after install.");

  const brief = join(dir, "src/milk-ui/brief.js");
  const original = readFileSync(brief, "utf8");
  assert.match(original, /Le Brief/);
  writeFileSync(brief, original.replace("Le Brief", "Ma revue"));
  cpSync("tests/registry-roundtrip/consumer", join(dir, "src"), { recursive: true });
  cpSync("examples/registry/LICENSE", join(dir, "src/milk-ui/LICENSE.txt"));
  build(dir);

  async function api(path, cookie = "", body, status = 200, method = body ? "POST" : "GET") {
    const response = await fetch(origin + "/api/" + path, {
      method, headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, status, method + " " + path);
    const json = await response.json();
    const session = response.headers.getSetCookie().map(item => item.split(";")[0]).join("; ");
    return { json, session };
  }

  const owner = await api("join", "", {
    name: "Camille", email: "camille@example.org", password: random(), token: bootstrap,
  });
  const { token } = (await api("tokens", owner.session, { name: "Registry test" })).json;
  const live = cli(dir, token, "deploy");
  assert.equal(live.url, origin + "/apps/marches");
  assert.equal(live.version, 1);

  const invite = await api("invites", owner.session, {});
  const credentials = { email: "lou@example.org", password: random() };
  const viewer = await api("join", "", { ...credentials, name: "Lou", token: invite.json.token });
  const app = "apps/marches";
  await api(app, viewer.session, undefined, 404);
  await api(app + "/members/" + viewer.json.user.id, owner.session, { role: "viewer" }, 200, "PUT");
  async function verifyGrants() {
    const { members, connections } = (await api(app, owner.session)).json;
    assert.deepEqual(Object.fromEntries(members.map(m => [m.id, m.role])), {
      [owner.json.user.id]: "owner", [viewer.json.user.id]: "viewer",
    });
    assert.deepEqual(connections, []);
    await api(app + "/checkout", viewer.session, undefined, 403);
  }
  await verifyGrants();

  cli(root, token, "checkout", live.url, "--into", "review");
  const review = join(root, "review");
  const source = readdirSync(join(dir, "src"), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => relative(dir, join(entry.parentPath, entry.name)));
  for (const path of ["milk.yaml", "components.json", ...source]) {
    assert.ok(readFileSync(join(review, path)).equals(readFileSync(join(dir, path))), path);
  }
  const page = join(review, "src/index.html");
  writeFileSync(page, readFileSync(page, "utf8").replace("<h1>Marchés publics</h1>", "<h1>Veille des marchés</h1>"));
  // Discard the recovered build so a stale copy cannot satisfy the browser assertions.
  rmSync(join(review, "web"), { recursive: true });
  build(review);
  const draft = cli(review, token, "deploy", "--preview");
  const promoted = cli(review, token, "promote", draft.revisionId);
  assert.equal(promoted.version, 2);
  await verifyGrants();
  t.diagnostic("Source bytes restored. Rebuilt v2 with unchanged owner/viewer roles and viewer checkout denied.");

  const shots = mkdtempSync(join(tmpdir(), "milk-registry-"));
  t.diagnostic("Portal screenshots: " + shots);
  await verifyBrowser(origin, live.url, credentials, shots);
});
