import assert from "node:assert/strict";
import { test } from "node:test";
import { stripePreset, type ApiCatalog, type AppConfig, type HttpIntegration } from "../../packages/core/src/index.js";
import { fixture, project, random } from "./fixture.js";

const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64");
function bundle(slug: string, api: string[] = []) {
  const { assets } = project(slug);
  const manifest = { app: slug, frontend: "web", services: { api } };
  const mock = { $env: { SITE_TITLE: "Local" }, $api: { balance: { amount: 1 } } };
  return { manifest, assets, source: { "milk.yaml": encode(manifest), "milk/fixtures.json": encode(mock) } };
}
const definition: HttpIntegration = {
  kind: "http", origin: "https://provider.example", auth: "bearer", actions: [
    { name: "balance", title: "Solde", method: "GET", path: "/v1/balance", fields: [] },
    { name: "invoices", title: "Factures", method: "GET", path: "/v1/invoices", fields: ["limit"] },
  ],
};
const api = (revisionId: string, name: string, input = {}) => ({
  revisionId, request: { id: "external", op: "api.call", args: { name, input } },
});
const env = (revisionId: string, name = "SITE_TITLE") => ({
  revisionId, request: { id: "env", op: "env.get", args: { name } },
});
type Client = Awaited<ReturnType<typeof fixture>>["owner"]["request"];
async function team(admin: Client) {
  const data: ApiCatalog = await admin("integrations");
  assert.ok(data.management);
  return data.management;
}
async function grant(admin: Client, slug: string, allow: string[]) {
  const { integrations: [service], apps } = await team(admin);
  const app = apps.find(a => a.slug === slug)!;
  await admin("integrations/" + service.id + "/apps/" + slug, "PUT", { appId: app.id, revision: service.revision, allow });
}

test("one team connection, separate action approvals, local previews, no agent execution and revocation", async t => {
  const keys = [random(), random()];
  const calls: object[] = [];
  let during = async () => {};
  const { owner, invite, pool, app } = await fixture(t, { async externalApi(def, action, key, input) {
    calls.push({ correctKey: key === keys[0] ? 1 : key === keys[1] ? 2 : 0, path: action.path, input });
    await during();
    return { amount: 88 };
  } });
  const admin = owner.request;
  const member = (await invite("builder")).request;
  const setup = { label: "Facturation", definition, key: keys[0] };
  await member("integrations", "POST", setup, 403);
  await admin("integrations", "POST", setup);
  await admin("integrations", "POST", setup, 409);
  const safe = await member("integrations");
  assert.equal(safe.management, undefined);
  assert.deepEqual(safe.actions[1], { provider: "http", name: "invoices", label: "Facturation", title: "Factures",
    method: "GET", fields: ["limit"], enabled: true });
  assert.equal(JSON.stringify(safe).includes("provider.example"), false);
  assert.ok(!JSON.stringify(await team(admin)).includes(keys[0]));
  const { rows: [stored] } = await pool.query("select * from milk.integrations");
  assert.ok(stored.ciphertext && !JSON.stringify(stored).includes(keys[0]));

  const draft = await member("deploy", "POST", { ...bundle("cash", ["balance"]), mode: "draft" });
  const draft2 = await member("deploy", "POST", { ...bundle("billing", ["invoices"]), mode: "draft" });
  const run = (name = "balance", args = {}) => member("apps/cash/runtime", "POST", api(draft.revisionId, name, args));
  assert.deepEqual((await run()).data, { amount: 1 });
  assert.equal((await member("apps/billing/runtime", "POST", api(draft2.revisionId, "invoices"))).error.code, "PREVIEW_DENIED");
  assert.equal(calls.length, 0);
  const promote = "revisions/" + draft.revisionId + "/promote";
  const refused = await member(promote, "POST", { version: 0 }, 409);
  assert.equal(refused.error.code, "API_NOT_CONNECTED");
  assert.match(refused.error.message, /balance.*studio\/cash#variables/);
  const { apps, integrations: [service] } = await team(admin);
  assert.deepEqual(apps.map(a => [a.slug, a.requested, a.audience]), [["billing", ["invoices"], 1], ["cash", ["balance"], 1]]);
  const url = "integrations/" + service.id;
  const selection = { revision: service.revision, allow: ["balance"], appId: apps[1].id };
  await member(url + "/apps/cash", "PUT", selection, 403);
  await admin(url + "/apps/billing", "PUT", selection, 409);
  await admin(url + "/apps/cash", "PUT", { ...selection, allow: ["absent"] }, 400);
  await admin(url + "/apps/cash", "PUT", selection);
  await admin(url + "/apps/cash", "PUT", selection, 409);
  await member(promote, "POST", { version: 0 });
  assert.deepEqual((await run()).data, { amount: 88 });
  assert.equal((await run("invoices")).error.code, "UNDECLARED_SERVICE");
  assert.equal((await run("balance", { page: 1 })).error.code, "API_INPUT");
  const config: AppConfig = await member("apps/cash/config");
  assert.deepEqual(config.actions.map(a => a.authorized), [true, false]);
  assert.deepEqual(config.declared, ["balance"]);
  assert.deepEqual(config.integrations, []);
  const { token } = await member("tokens", "POST", { name: "Builder" });
  const cli = (path: string, data?: object) => app.request("https://milk.example/api/" + path, {
    method: data ? "POST" : "GET", body: JSON.stringify(data),
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
  });
  assert.equal((await cli("apps/cash/runtime", api(draft.revisionId, "balance"))).status, 403);
  assert.equal((await cli("integrations", setup)).status, 403);
  assert.equal((await (await cli("apps/cash/config")).json()).integrations, undefined);
  const promote2 = "revisions/" + draft2.revisionId + "/promote";
  await member(promote2, "POST", { version: 0 }, 409);
  await grant(admin, "billing", ["invoices"]);
  await member(promote2, "POST", { version: 0 });
  const revision = async () => (await team(admin)).integrations[0].revision;
  await admin(url, "PUT", { revision: await revision(), key: keys[1] });
  const bill = await member("apps/billing/runtime", "POST", api(draft2.revisionId, "invoices", { limit: 3 }));
  assert.deepEqual(bill.data, { amount: 88 });
  assert.deepEqual(calls, [
    { correctKey: 1, path: "/v1/balance", input: {} }, { correctKey: 2, path: "/v1/invoices", input: { limit: 3 } },
  ]);
  await admin(url, "PUT", { revision: await revision(), enabled: false });
  assert.equal((await run()).error.code, "API_NOT_CONNECTED");
  await admin(url, "PUT", { revision: await revision(), enabled: true });
  during = () => grant(admin, "cash", []);
  assert.equal((await run()).error.code, "API_NOT_CONNECTED");
  const stats = (await team(admin)).integrations[0];
  assert.deepEqual([stats.calls, stats.failures, stats.grants.length], [3, 1, 1]);
  const changed = { ...definition, actions: [definition.actions[0], { ...definition.actions[1], path: "/v2/reports" }] };
  await admin(url, "PUT", { revision: stats.revision, definition: { ...changed, origin: "https://new.example" } }, 400);
  await admin(url, "PUT", { revision: stats.revision, definition: changed });
  assert.deepEqual((await team(admin)).integrations[0].grants, []);
  await admin(url, "DELETE", { revision: await revision() });
  assert.equal((await team(admin)).integrations.length, 0);
  const audit = (await pool.query("select * from milk.audit")).rows;
  assert.ok(keys.every(key => !JSON.stringify(audit).includes(key)));
});

test("public values have explicit preview overrides, app secrets do not leave their scope or survive transfer", async t => {
  const key = random();
  let output: unknown = { total: 4 };
  const { owner, invite, pool, app } = await fixture(t, { async externalApi() { return output; } });
  const admin = owner.request;
  const editor = await invite("editor");
  const viewer = await invite("viewer");
  const path = "apps/report/";
  const draft = await admin("deploy", "POST", { ...bundle("report", ["balance"]), mode: "draft" });
  const rev = draft.revisionId;
  const variable = path + "variables/SITE_TITLE";
  const config = async (): Promise<AppConfig> => admin(path + "config");
  const get = async (id = rev, name = "SITE_TITLE") => (await admin(path + "runtime", "POST", env(id, name))).data;
  assert.equal(await get(), "Local");
  assert.equal(await get(rev, "EMPTY"), null);
  await admin(path + "members/" + editor.id, "PUT", { role: "editor" });
  const title = { value: "Titre public" };
  await editor.request(variable, "PUT", title, 403);
  await admin(path + "variables/APP_PRIVATE_KEY", "PUT", title, 400);
  await admin(path + "variables/TEAM", "PUT", { value: "sk_test_" + random() }, 400);
  await admin(variable, "PUT", title);
  await admin(variable, "PUT", title, 409);
  assert.equal(await get(), "Local");
  const first = (await config()).variables[0].details!;
  assert.equal(first.value, title.value);
  const previewValue = "Prévisualisation";
  await admin(variable, "PUT", { ...first, previewValue });
  await admin(variable, "DELETE", { revision: first.revision }, 409);
  assert.equal(await get(), previewValue);
  const secret = { app: "report", label: "Rapports", definition, key };
  await editor.request("integrations", "POST", secret, 403);
  await admin("integrations", "POST", { ...secret, label: key }, 400);
  await admin("integrations", "POST", { ...secret, definition: { ...definition, origin: "https://internal.local" } }, 400);
  await admin("integrations", "POST", secret);
  const restricted = await editor.request(path + "config");
  assert.deepEqual(restricted.variables, [{ name: "SITE_TITLE", preview: true }]);
  assert.equal(restricted.integrations, undefined);
  const { token } = await admin("tokens", "POST", { name: "Inspector" });
  const inspect = async (path: string) => (await app.request("https://milk.example/api/" + path,
    { headers: { authorization: "Bearer " + token } })).json();
  assert.deepEqual(await inspect(path + "config"), restricted);
  assert.deepEqual((await inspect("integrations")).actions, []);
  assert.equal((await inspect("integrations")).projects, undefined);
  assert.equal((await inspect("integrations")).management, undefined);
  assert.deepEqual((await team(admin)).integrations, []);
  const [privateService] = (await config()).integrations!;
  assert.ok(!JSON.stringify(await config()).includes(key));
  const service = "integrations/" + privateService.id;
  await admin(service, "DELETE", { revision: privateService.revision }, 404);
  await admin("revisions/" + rev + "/promote", "POST", { version: 0 });
  await admin(path + "members/" + viewer.id, "PUT", { role: "viewer" });
  await viewer.request(path + "config", "GET", undefined, 403);
  assert.equal(await get(), title.value);
  assert.equal((await viewer.request(path + "runtime", "POST", env(rev))).data, title.value);
  const call = () => admin(path + "runtime", "POST", api(rev, "balance"));
  assert.deepEqual((await call()).data, output);
  for (output of [{ leak: "copy " + key }, { nested: [{ access_token: random() }] }, { value: "re_" + random() }]) {
    const reply = await call();
    assert.equal(reply.error.code, "API_FORMAT");
    assert.ok(!JSON.stringify(reply).includes(key));
  }
  output = { total: 2 };
  await admin("organizations", "POST", { name: "Elsewhere" });
  await admin("deploy", "POST", bundle("isolated-report"));
  assert.deepEqual((await admin("apps/isolated-report/config")).variables, []);
  await admin(service, "DELETE", { app: "isolated-report", revision: privateService.revision }, 404);
  await admin("organizations/default/switch", "POST", {});
  const current = (await config()).variables[0].details!;
  await admin(variable, "DELETE", { revision: current.revision });
  assert.equal(await get(), null);
  await pool.query(`update milk.integrations set definition=jsonb_set(definition,'{origin}','"https://other.example"')`);
  assert.equal((await call()).error.code, "DISCONNECTED");
  await admin(path + "transfer", "POST", { userId: editor.id });
  assert.equal((await call()).error.code, "API_NOT_CONNECTED");
  assert.deepEqual((await editor.request(path + "config")).integrations, []);
  const trace = (await pool.query("select * from milk.audit")).rows;
  assert.ok(!JSON.stringify(trace).includes(key) && !JSON.stringify(trace).includes(title.value));
});

test("shared MCP actions use only the explicit service credential and the reviewed tool contract", async t => {
  const { owner, state } = await fixture(t);
  const admin = owner.request;
  const key = random();
  const personal = random();
  const url = "https://synthetic.example/mcp";
  const id = "directory@1";
  await admin("connectors/discover", "POST", { url });
  await admin("connectors", "POST", { id, name: "Directory", url, tools: ["lookup"] });
  await admin("connections/" + id, "PUT", { credentials: { token: personal } });
  const action = { name: "search", method: "MCP", title: "Rechercher", tool: "lookup" };
  const definition = { kind: "mcp", connector: id, actions: [action] };
  await admin("integrations", "POST", { label: "Directory", definition: { ...definition,
    actions: [{ ...action, tool: "unapproved" }] }, key }, 400);
  await admin("integrations", "POST", { label: "Directory", definition, key });
  const { actions } = await admin("integrations");
  assert.equal(actions[0].fields.includes("q"), true);
  const { revisionId } = await admin("deploy", "POST", { ...bundle("directory-query", ["search"]), mode: "draft" });
  await grant(admin, "directory-query", ["search"]);
  await admin("revisions/" + revisionId + "/promote", "POST", { version: 0 });
  const run = (input: object) => admin("apps/directory-query/runtime", "POST", api(revisionId, "search", input));
  assert.equal((await run({ q: 4 })).error.code, "INVALID_REQUEST");
  assert.deepEqual((await run({ q: "sample" })).data, { total: 2 });
  assert.equal(state.calls.at(-1)?.authorization === "Bearer " + key, true);
  await admin("connections/" + id, "DELETE", {});
  assert.deepEqual((await run({ q: "sample" })).data, { total: 2 });
});

test("provider catalog and Slack bot with fixed channel, no arbitrary payloads, private project selection and validation", async t => {
  const credential = "xoxb-" + random();
  const channel = "C000000001";
  const inputs: unknown[] = [];
  let refuse = false;
  const { owner, invite, pool } = await fixture(t, { async externalApi(def, action, key, input) {
    assert.equal(def.origin, "https://slack.com");
    if (action.path === "/api/auth.test") {
      assert.deepEqual(input, {});
      return key === credential ? { ok: true, bot_id: "B1234", team_id: "T1234" } : { ok: false, error: "invalid_auth" };
    }
    assert.equal(action.path, "/api/chat.postMessage");
    assert.ok(key === credential);
    inputs.push(input);
    return refuse ? { ok: false, error: "not_in_channel" } :
      { ok: true, ts: "1000.000100", channel, message: { text: "omitted" } };
  } });
  const admin = owner.request;
  const builder = (await invite("builder")).request;
  const { revisionId } = await builder("deploy", "POST", { ...bundle("alertes", ["slack_alerte"]), mode: "draft" });
  const role = { name: "slack_alerte", method: "SLACK", channel, title: "Partager une alerte" };
  const proposal = { label: "Alertes", definition: { kind: "slack", actions: [role] }, key: credential };
  const setup = { ...proposal, app: "alertes" };
  await admin("integrations", "POST", setup, 404);
  await builder("integrations", "POST", { ...setup, key: "xoxb-" + random() }, 403);
  const before: ApiCatalog = await builder("integrations");
  assert.deepEqual(before.projects?.map(a => a.slug), ["alertes"]);
  assert.deepEqual(before.providers.map(p => p.id), ["stripe", "slack", "resend", "s3", "http", "mcp"]);
  assert.ok(before.providers.every(p => p.available === 0 && p.scopes.includes("app") && p.scopes.includes("organization")));
  await builder("integrations", "POST", setup);
  assert.deepEqual(inputs, []);
  const run = (input: object) => builder("apps/alertes/runtime", "POST", api(revisionId, role.name, input));
  const text = "Exemple synthétique";
  assert.equal((await run({ text })).error.code, "PREVIEW_DENIED");
  await builder("revisions/" + revisionId + "/promote", "POST", { version: 0 });
  assert.equal((await run({ text, channel: "C000000002" })).error.code, "API_INPUT");
  assert.equal((await run({ text, blocks: [] })).error.code, "API_INPUT");
  assert.equal((await run({ text: "  " })).error.code, "API_INPUT");
  assert.deepEqual(inputs, []);
  assert.deepEqual((await run({ text })).data, { sent: true, ts: "1000.000100" });
  assert.deepEqual(inputs, [{ text, channel, mrkdwn: false, unfurl_links: false, unfurl_media: false, parse: "none" }]);
  refuse = true;
  assert.equal((await run({ text })).error.code, "SLACK_CHANNEL");
  assert.equal((await builder("integrations")).actions.length, 0);
  assert.ok(!JSON.stringify((await pool.query("select * from milk.api_events")).rows).includes(text));
  const { integrations: [privateService] } = await builder("apps/alertes/config");
  await builder("integrations/" + privateService.id, "DELETE", { app: "alertes", revision: privateService.revision });
  await admin("integrations", "POST", proposal);
  assert.equal((await builder("integrations")).providers.find((p: { id: string }) => p.id === "slack").available, 1);
  assert.equal((await run({ text })).error.code, "API_NOT_CONNECTED");
  await grant(admin, "alertes", [role.name]);
  refuse = false;
  assert.equal((await run({ text })).data.sent, true);
});

test("Stripe verifies only the selected reads, checks replacement keys and preserves the prior grant on failure", async t => {
  const key = "rk_test_" + random();
  const calls: object[] = [];
  const { owner, invite } = await fixture(t, { async externalApi(def, action, credential, input) {
    assert.equal(def.origin, "https://api.stripe.com");
    if (credential !== key) return { error: "invalid" };
    calls.push({ path: action.path, input });
    return action.path === "/v1/balance" ? { object: "balance", available: [] } : { object: "list", data: [] };
  } });
  const admin = owner.request;
  const member = (await invite("editor")).request;
  await member("integrations", "POST", { key, label: "Stripe", definition: stripePreset }, 403);
  assert.deepEqual(calls, []);
  await admin("integrations", "POST", { key, label: "Stripe", definition }, 400);
  await admin("integrations", "POST", { key, label: "Stripe", definition: stripePreset });
  assert.deepEqual(calls, [{ path: "/v1/balance", input: {} }, { path: "/v1/payouts", input: { limit: 1 } }]);
  const { revisionId } = await member("deploy", "POST", { ...bundle("treasury", ["stripe_solde"]), mode: "draft" });
  await grant(admin, "treasury", ["stripe_solde"]);
  await member("revisions/" + revisionId + "/promote", "POST", { version: 0 });
  const [service] = (await team(admin)).integrations;
  await admin("integrations/" + service.id, "PUT", { key: random(), revision: service.revision }, 502);
  const runtime = () => member("apps/treasury/runtime", "POST", api(revisionId, "stripe_solde"));
  assert.deepEqual((await runtime()).data, { object: "balance", available: [] });
  await admin("integrations/" + service.id, "PUT", { revision: service.revision,
    definition: { ...stripePreset, actions: [stripePreset.actions[0]] } });
  assert.deepEqual((await runtime()).data, { object: "balance", available: [] });
});
