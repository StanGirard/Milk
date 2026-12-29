// Test both operator-controlled wildcard addresses and individual customer DNS.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { migrate } from "../../apps/server/src/base/index.js";
import { compose } from "../../apps/server/src/composition/app.js";
import { cluster } from "../auth/cluster.js";

const random = () => randomBytes(32).toString("hex");
const host = "milk.example.org";
const publicOrigin = "https://" + host;
const target = "edge.example.org";
const alias = "brief.example.org";
const domains = "/api/apps/brief/domains";

test("owner session, org isolation, global collision, proof rotation and host gate", async t => {
  const pool = cluster(t);
  await migrate(pool);
  process.env.MILK_DOMAINS_ENABLED = "true";
  process.env.MILK_DOMAIN_TARGET = "default-edge.example.org";
  process.env.MILK_DOMAIN_TARGETS = JSON.stringify({ [alias]: target });
  process.env.MILK_APP_DOMAIN = host;
  const managed = "brief." + host;
  process.env.MILK_PREVIOUS_ORIGIN = "https://old.example.org";
  const bootstrapToken = random();
  let txt = "";
  let cname = target;
  let duringLookup = async () => {};
  const secret = random();
  const instance = () => compose({
    publicOrigin, secret, bootstrapToken, crispyUrl: undefined,
    databaseUrl: "", port: 443, postgrestBin: "",
  }, pool, {
    async ready() { return true; }, async close() {}, async query() { assert.fail(); },
  }, {
    async resolveTxt() {
      const proof = txt;
      await duringLookup();
      return [[proof]];
    },
    async resolveCname() { return [cname]; },
  });
  let app = instance();
  async function api(path: string, cookie: string, input?: object, status = 200, method = input ? "POST" : "GET") {
    const res = await app.request(publicOrigin + path, {
      method, headers: { host, origin: publicOrigin, cookie, "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    assert.equal(res.status, status, method + " " + path + " returned " + res.status);
    const cookies = res.headers.getSetCookie();
    assert.ok(cookies.every(item => !/;\s*domain=/i.test(item)));
    return { json: await res.json(), cookie: cookies.map(item => item.split(";")[0]).join("; ") };
  }
  function join(name: string, token: string) {
    return api("/api/join", "", { token, name, email: name + "@example.org", password: random() });
  }
  const { cookie: owner } = await join("owner", bootstrapToken);
  const { cookie: member } = await join("member", (await api("/api/invites", owner, {})).json.token);
  for (const [name, cookie] of [["brief", owner], ["other", member]]) {
    const manifest = { app: name, frontend: "web" };
    await api("/api/deploy", cookie, {
      manifest, source: { "milk.yaml": Buffer.from(JSON.stringify(manifest)).toString("base64") },
      assets: { "index.html": "YQ==" },
    });
  }
  const body = { host: alias };
  const resolveLink = "/api/links/resolve";
  await api(resolveLink, "", { host: managed }, 401);
  await api(resolveLink, owner, { host: "not-an-app." + host }, 404);
  await api(resolveLink, owner, { host: "https://" + managed + "/" }, 400);
  await api(resolveLink, owner, { host: managed, extra: true }, 400);
  assert.deepEqual((await api(resolveLink, owner, { host: managed.toUpperCase() })).json, { slug: "brief" });
  await api(resolveLink, member, { host: managed }, 404);
  const verify = domains + "/verify";
  for (const reserved of [host, target, managed, "old.example.org", "localhost", "*.example.org"]) {
    await api(domains, owner, { host: reserved }, 400);
  }
  await api(domains, owner, { ...body, app_id: "other" }, 400);
  const { json: pending } = await api(domains, owner, { host: alias.toUpperCase() });
  assert.match(pending.challenge, /^[0-9a-f]{64}$/);
  assert.deepEqual(pending, { host: alias, verified: false, target, challenge: pending.challenge });
  assert.deepEqual((await api(domains, owner)).json, { domains: [pending], managed });
  await api(resolveLink, owner, body, 404);
  const managedVisit = (name: string, path = "/") =>
    app.request("https://" + name + path, { headers: { host: name } });
  for (const slug of ["brief", "unknown-app"]) {
    const visit = await managedVisit(slug + "." + host);
    assert.equal(visit.headers.get("location"), publicOrigin + "/apps/" + slug + "#");
    assert.equal(visit.headers.get("set-cookie"), null);
  }
  const probe = await app.request("https://" + managed, { method: "HEAD", headers: { host: managed } });
  assert.equal(probe.status, 302);
  assert.equal(probe.headers.get("location"), publicOrigin + "/apps/brief#");
  assert.equal(await probe.text(), "");
  assert.equal((await managedVisit("two." + managed)).status, 421);
  assert.equal((await managedVisit(managed, "/api/me")).status, 421);
  await api(domains, member, undefined, 403);
  await api(domains, member, body, 403);
  await api(verify, member, body, 403);
  await api(domains, member, body, 403, "DELETE");
  const other = "/api/apps/other/domains";
  await api(other, member, body, 409);
  await api(other + "/verify", member, body, 404);
  await api(other, member, body, 404, "DELETE");
  const switched = await api("/api/organizations", owner, { name: "Isolated" });
  assert.notEqual(switched.json.current, "default");
  await api(resolveLink, owner, { host: managed }, 404);
  await api(domains, owner, undefined, 404);
  await api(verify, owner, body, 404);
  await api(domains, owner, body, 404, "DELETE");
  await api("/api/organizations/default/switch", owner, {});

  function visit(path = "/", method = "GET") {
    return app.request("https://" + alias + path, { method, headers: { host: alias } });
  }
  assert.equal((await visit()).status, 421);
  assert.equal((await api(verify, owner, body)).json.verified, false);
  txt = pending.challenge;
  cname = "wrong.example.org";
  assert.equal((await api(verify, owner, body)).json.verified, false);
  cname = target;
  assert.deepEqual((await api(verify, owner, body)).json, { ...pending, verified: true });
  assert.deepEqual((await api(resolveLink, owner, body)).json, { slug: "brief" });
  await api(resolveLink, member, body, 404);
  const redirect = await visit();
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), publicOrigin + "/apps/brief#");
  assert.equal(redirect.headers.get("set-cookie"), null);
  const head = await visit("/", "HEAD");
  assert.equal(head.status, 302);
  assert.equal(head.headers.get("location"), redirect.headers.get("location"));
  assert.equal((await visit("/?code=synthetic", "HEAD")).status, 421);
  for (const port of ["443", "8443"]) {
    const response = await app.request("https://" + alias, { headers: { host: alias + ":" + port } });
    assert.equal(response.headers.get("location"), publicOrigin + "/apps/brief#");
  }
  for (const port of ["", "0", "65536", "443:80", "abc"]) {
    assert.equal((await app.request("https://" + alias, { headers: { host: alias + ":" + port } })).status, 421);
  }
  const ageReservation = () => pool.query(`
    UPDATE milk.app_domains SET created_at = now() - interval '25 hours' WHERE host=$1`, [alias]);
  await ageReservation();
  await api(other, member, body, 409); // A verified alias never expires by age.
  for (const path of ["/api/me", "/apps/other", "/login", "/?code=synthetic"]) {
    assert.equal((await visit(path)).status, 421);
  }
  assert.equal((await visit("/", "POST")).status, 421);
  txt = "expired";
  await api(resolveLink, owner, body, 404);
  assert.equal((await visit()).status, 421);
  assert.equal((await api(verify, owner, body)).json.verified, false);
  await api(other, member, body, 409); // A failed recheck starts a fresh repair window.
  txt = pending.challenge;
  assert.equal((await visit()).status, 421);
  duringLookup = async () => {
    await api("/api/organizations/" + switched.json.current + "/switch", owner, {});
    duringLookup = async () => {};
  };
  await api(verify, owner, body, 404);
  await api("/api/organizations/default/switch", owner, {});
  assert.equal((await visit()).status, 421);
  duringLookup = async () => {
    await api(domains, owner, body, 200, "DELETE");
    const replacement = (await api(domains, owner, body)).json;
    assert.notEqual(replacement.challenge, pending.challenge);
    duringLookup = async () => {};
  };
  await api(verify, owner, body, 404);
  assert.equal((await api(verify, owner, body)).json.verified, false);
  assert.equal((await visit()).status, 421);
  await ageReservation();
  assert.equal((await api(verify, owner, body)).json.verified, false);
  const reclaimed = (await api(other, member, body)).json;
  assert.notEqual(reclaimed.challenge, pending.challenge);
  assert.equal(reclaimed.verified, false);
  assert.deepEqual((await api(domains, owner)).json, { domains: [], managed });
  assert.equal((await api(other + "/verify", member, body)).json.verified, false);
  delete process.env.MILK_DOMAIN_TARGET;
  app = instance();
  const onlyManaged = { domains: [], managed: "other." + host, allowCustom: false };
  assert.deepEqual((await api(other, member)).json, { ...onlyManaged, inactive: [alias] });
  await api(domains, owner, body, 404, "DELETE");
  await api(other, member, body, 503);
  await api(other, member, body, 200, "DELETE");
  assert.deepEqual((await api(other, member)).json, onlyManaged);
});

test("one DNS proof creates two distinct routes for the organization and fails closed on loss or reassignment", async t => {
  const pool = cluster(t);
  await migrate(pool);
  const root = "tools.example.org";
  const edge = "edge.example.net";
  const zones = "/api/domain-zones";
  const zone = { host: root };
  const bootstrapToken = random();
  process.env.MILK_DOMAINS_ENABLED = "true";
  process.env.MILK_APP_DOMAIN = host;
  process.env.MILK_DOMAIN_TARGET = target;
  process.env.MILK_DOMAIN_TARGETS = JSON.stringify({ ["*." + root]: edge });
  let txt = "";
  let cname = "";
  const lookups: string[] = [];
  const app = compose({
    publicOrigin, secret: random(), bootstrapToken, crispyUrl: undefined,
    databaseUrl: "", port: 443, postgrestBin: "",
  }, pool, {
    async ready() { return true; }, async close() {}, async query() { assert.fail(); },
  }, {
    async resolveTxt(name) {
      lookups.push(name);
      return name === "_milk-zone." + root ? [[txt]] : [];
    },
    async resolveCname(name) {
      lookups.push(name);
      return [cname + "."];
    },
  });
  async function api(path: string, cookie: string, input?: object, status = 200, method = input ? "POST" : "GET") {
    const response = await app.request(publicOrigin + path, {
      method, headers: { host, origin: publicOrigin, cookie, "content-type": "application/json" }, body: JSON.stringify(input),
    });
    assert.equal(response.status, status, method + " " + path);
    return { data: await response.json(), cookie: response.headers.getSetCookie().map(s => s.split(";")[0]).join("; ") };
  }
  const join = async (name: string, token: string) => (await api("/api/join", "", {
    name, email: name + "@example.org", password: random(), token,
  })).cookie;
  const admin = await join("admin", bootstrapToken);
  const editor = await join("editor", (await api("/api/invites", admin, {})).data.token);
  for (const [name, cookie] of [["agenda", admin], ["tasks", editor]]) {
    const manifest = { app: name, frontend: "web" };
    await api("/api/deploy", cookie, {
      manifest, source: { "milk.yaml": Buffer.from(JSON.stringify(manifest)).toString("base64") },
      assets: { "index.html": "YQ==" },
    });
  }
  const assign = (app: string, member: string, label: string, status = 200) =>
    api("/api/apps/" + app + "/subdomains", member, { label, zone: root }, status);
  const visit = (label: string) => {
    const hostname = label + "." + root;
    return app.request("https://" + hostname + "/", { headers: { host: hostname } });
  };
  for (const wrong of [host, "co.uk", "github.io", "*.example.org", "localhost", "label." + host]) {
    await api(zones, admin, { host: wrong }, 400);
  }
  await api(zones, editor, zone, 403);
  const { data: reserved } = await api(zones, admin, zone);
  assert.equal(reserved.target, edge);
  txt = reserved.challenge;
  await api(zones + "/verify", editor, zone, 403);
  assert.deepEqual((await api(zones + "/verify", admin, zone)).data, { txt: true, wildcard: false, verified: false });
  await assign("tasks", editor, "orders", 404);
  cname = edge;
  assert.equal((await api(zones + "/verify", admin, zone)).data.verified, true);
  assert.ok(lookups.some(name => /^milk-[a-f0-9]+\.tools\.example\.org$/.test(name)));
  const listed = (await api(zones, editor)).data;
  assert.equal(listed.zones.length, 1);
  assert.equal(listed.zones[0].challenge, undefined);
  await assign("tasks", admin, "orders", 404);
  await assign("tasks", editor, "nested.name", 400);
  await assign("tasks", editor, "orders");
  await assign("agenda", admin, "orders", 409);
  await assign("agenda", admin, "calendar");
  assert.equal((await visit("orders")).headers.get("location"), publicOrigin + "/apps/tasks#");
  assert.equal((await visit("calendar")).headers.get("location"), publicOrigin + "/apps/agenda#");
  assert.equal((await visit("unknown")).status, 421);
  assert.equal((await api(zones, admin)).data.zones[0].assigned, 2);
  await api(zones, admin, zone, 409, "DELETE");
  const isolated = await api("/api/organizations", admin, { name: "Different team" });
  assert.notEqual(isolated.data.current, "default");
  assert.deepEqual((await api(zones, admin)).data.zones, []);
  await api(zones, admin, zone, 409);
  await api(zones + "/verify", admin, zone, 404);
  await api(zones, admin, zone, 404, "DELETE");
  await api("/api/organizations/default/switch", admin, {});
  cname = target;
  await assign("tasks", editor, "other", 409);
  assert.equal((await visit("orders")).status, 421);
  cname = edge;
  txt = "no proof";
  assert.equal((await visit("orders")).status, 421);
  assert.equal((await api(zones + "/verify", admin, zone)).data.verified, false);
  txt = reserved.challenge;
  assert.equal((await visit("orders")).status, 421);
  await api(zones + "/verify", admin, zone);
  assert.equal((await visit("orders")).status, 302);
  await api("/api/apps/agenda/domains", admin, { host: "calendar." + root }, 200, "DELETE");
  await api("/api/apps/tasks", editor, { confirm: "tasks" }, 200, "DELETE");
  await api(zones, admin, zone, 200, "DELETE");
  assert.equal((await visit("orders")).status, 421);
});
