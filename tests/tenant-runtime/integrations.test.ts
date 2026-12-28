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
  assert.deepEqual(apps[1].requests, [{ revisionId: draft.revisionId, live: false, names: ["balance"] }]);
  const selection = { revision: service.revision, allow: ["balance"], appId: apps[1].id,
    request: { name: "balance", revisionId: draft.revisionId } };
  await admin(url + "/apps/cash", "PUT", { ...selection,
    request: { name: "balance", revisionId: draft2.revisionId } }, 409);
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
  assert.equal((await run({ q: 4 })).error.code, "API_INPUT");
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

test("named secrets stay scoped, are destination bound and rotate for approved projects without redeploying", async t => {
  const values = [random(), random(), random()];
  const used: number[] = [];
  const { owner, invite, app, pool } = await fixture(t, { async externalApi(_def, _action, key) {
    used.push(values.indexOf(key));
    return { amount: 5 };
  } });
  const admin = owner.request;
  const builder = await invite("builder");
  const member = builder.request;
  const name = "CRM_API_KEY";
  const shared = { name, value: values[0] };
  await member("secrets", "POST", shared, 403);
  await admin("secrets", "POST", shared);
  await admin("secrets", "POST", shared, 409);
  const scope = { app: "private" };
  const deployments = await Promise.all(["first", "second", "private"].map(slug =>
    member("deploy", "POST", { ...bundle(slug, [slug === "private" ? "personal" : "balance"]), mode: "draft" })));
  await member("secrets", "POST", { ...scope, name, value: values[2] });
  const privateConfig = async (): Promise<AppConfig> => member("apps/private/config");
  const personal = (await privateConfig()).secrets![0];
  const primary = (await team(admin)).secrets[0];
  const ref = ({ id, revision }: typeof primary) => ({ id, revision });
  assert.notEqual(primary.id, personal.id);
  assert.deepEqual(primary.uses, []);
  const apiSetup = { label: "CRM", definition, secret: ref(primary) };
  await member("integrations", "POST", { ...scope, ...apiSetup }, 404);
  await admin("integrations", "POST", { ...apiSetup, secret: ref(personal) }, 404);
  await admin("integrations", "POST", { ...apiSetup, key: values[1] }, 400);
  await admin("integrations", "POST", apiSetup);
  const one = { ...definition, actions: [{ ...definition.actions[0], name: "personal" }] };
  await admin("integrations", "POST", { ...apiSetup, definition: { ...one, origin: "https://different.example" } }, 409);
  await member("integrations", "POST", { ...scope, ...apiSetup, definition: one, secret: ref(personal) });
  await grant(admin, "first", ["balance"]);
  await grant(admin, "second", ["balance"]);
  for (const { revisionId } of deployments) await member("revisions/" + revisionId + "/promote", "POST", { version: 0 });
  const execute = async () => {
    for (const [i, slug] of ["first", "second", "private"].entries()) {
      const result = await member("apps/" + slug + "/runtime", "POST", api(deployments[i].revisionId, i === 2 ? "personal" : "balance"));
      assert.deepEqual(result.data, { amount: 5 });
    }
  };
  await execute();
  assert.deepEqual(used, [0, 0, 2]);
  assert.equal((await member("apps/private/runtime", "POST", env(deployments[2].revisionId, name))).data, null);
  const link = "secrets/" + primary.id;
  assert.equal((await admin(link, "DELETE", { revision: primary.revision }, 409)).error.code, "SECRET_IN_USE");
  await admin(link, "PUT", { revision: primary.revision, value: values[1] });
  await admin(link, "PUT", { revision: primary.revision, value: values[0] }, 409);
  await execute();
  assert.deepEqual(used, [0, 0, 2, 1, 1, 2]);
  const info = await team(admin);
  assert.deepEqual(info.secrets[0].uses, ["CRM"]);
  assert.equal(info.secrets[0].destination, "http:bearer:https://provider.example");
  const { token } = await admin("tokens", "POST", { name: "Agent" });
  const request = (path: string, data?: object) => app.request("https://milk.example/api/" + path, {
    method: data ? "POST" : "GET", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });
  assert.equal((await request("secrets", shared)).status, 403);
  assert.equal((await (await request("integrations")).json()).management, undefined);
  const stored = JSON.stringify([info, await privateConfig(), (await pool.query("select * from milk.secrets")).rows,
    (await pool.query("select * from milk.integrations")).rows, (await pool.query("select * from milk.audit")).rows]);
  assert.ok(values.every(value => !stored.includes(value)));
  await member("apps/private/transfer", "POST", { userId: owner.id });
  assert.deepEqual((await admin("apps/private/config")).secrets, []);
  await admin("integrations/" + info.integrations[0].id, "DELETE", { revision: info.integrations[0].revision });
  await admin(link, "DELETE", { revision: info.secrets[0].revision });
  assert.deepEqual((await team(admin)).secrets, []);
});

test("rotating a shared Slack secret checks the provider first and changing workspaces requires a new approval", async t => {
  const value = "xoxb-" + random();
  const next = "xoxb-" + random();
  const { owner } = await fixture(t, { async externalApi(_def, _action, key) {
    if (key !== value && key !== next) return { ok: false, error: "invalid_auth" };
    return { ok: true, bot_id: "B001", team_id: key === value ? "T001" : "T002" };
  } });
  const admin = owner.request;
  await admin("secrets", "POST", { name: "BOT", value });
  const [{ id, revision }] = (await team(admin)).secrets;
  const name = "alert";
  await admin("integrations", "POST", { label: "Alerts", secret: { id, revision },
    definition: { kind: "slack", actions: [{ name, method: "SLACK", channel: "C000000002", title: "Partager" }] } });
  await admin("deploy", "POST", { ...bundle("report", [name]), mode: "draft" });
  await grant(admin, "report", [name]);
  const path = "secrets/" + id;
  await admin(path, "PUT", { revision, value: "xoxb-" + random() }, 403);
  assert.equal((await admin(path, "PUT", { revision, value: next }, 409)).error.code, "ACCOUNT_CHANGED");
  const previous = await team(admin);
  assert.equal(previous.secrets[0].revision, revision);
  assert.equal(previous.integrations[0].grants.length, 1);
  await admin(path, "PUT", { revision, value: next, confirmAccountChange: true });
  assert.deepEqual((await team(admin)).integrations[0].grants, []);
});

test("an old CLI checkout cannot replace a different application reusing a slug and version", async t => {
  const { owner } = await fixture(t);
  const admin = owner.request;
  const slug = "rebuilt";
  const first = await admin("deploy", "POST", bundle(slug));
  await admin("apps/" + slug, "DELETE", { confirm: slug });
  const second = await admin("deploy", "POST", bundle(slug));
  assert.equal(first.version, second.version);
  for (const mode of ["draft", "publish"]) {
    const attempt = { ...bundle(slug), mode, version: 1, expectedRevisionId: first.revisionId };
    assert.equal((await admin("deploy", "POST", attempt, 409)).error.code, "VERSION_CONFLICT");
  }
  assert.equal((await admin("apps/" + slug + "/checkout")).revisionId, second.revisionId);
  const draft = await admin("deploy", "POST", { ...bundle(slug), mode: "draft", version: 1, expectedRevisionId: second.revisionId });
  const release = await admin("deploy", "POST", { ...bundle(slug), mode: "publish", version: 1, expectedRevisionId: draft.revisionId });
  assert.equal(release.version, 2);
});

test("draft review is revision-specific, rechecks new actions, observes preview activity and pins contracts across rollback", async t => {
  const { owner, invite } = await fixture(t);
  const admin = owner.request;
  const member = (await invite("creator")).request;
  const slug = "proposals";
  const path = "apps/" + slug;
  const proposal = (name: string) => member("deploy", "POST", { ...bundle(slug, [name]), version: 0, mode: "draft" });
  const a = await member("deploy", "POST", { ...bundle(slug, ["balance"]), mode: "draft" });
  const b = await proposal("invoices");
  const review = (id: string) => member(path + "/review/" + id);
  const before = await review(a.revisionId);
  assert.equal(before.state, "draft");
  assert.equal(before.otherDrafts, 1);
  assert.equal(before.codeValid, true);
  assert.equal(before.canPublish, false);
  assert.deepEqual(before.actions.map((a: { status: string }) => a.status), ["missing"]);
  assert.equal(before.actions[0].fixture, "ready");
  assert.equal((await review(b.revisionId)).actions[0].fixture, "missing");
  const key = random();
  await admin("integrations", "POST", { label: "Facturation", definition, key });
  const request = (await review(a.revisionId)).actions[0];
  assert.equal(request.status, "denied");
  assert.equal(new URL(request.approvalUrl).searchParams.get("revision"), a.revisionId);
  await grant(admin, slug, ["balance"]);
  for (const event of ["opened", "ready", "used"]) await member(path + "/observation/" + a.revisionId, "POST", { event });
  const ready = await review(a.revisionId);
  assert.ok(ready.canPublish && ready.preview.openedAt && ready.preview.readyAt && ready.preview.usedAt);
  assert.equal((await review(b.revisionId)).canPublish, false);
  assert.equal((await review(b.revisionId)).preview.readyAt, null);
  const promote = "revisions/" + a.revisionId + "/promote";
  await grant(admin, slug, []);
  await member(promote, "POST", { version: 0 }, 409);
  await grant(admin, slug, ["balance"]);
  await member(promote, "POST", { version: 0 });
  assert.equal((await review(b.revisionId)).state, "outdated");
  const replace = async (label: string, route: string) => {
    const { id, revision } = (await team(admin)).integrations[0];
    await admin("integrations/" + id, "PUT", { revision, definition: { ...definition, actions: [
      { ...definition.actions[0], title: label, path: route },
    ] } });
  };
  await replace("Another title", definition.actions[0].path);
  assert.equal((await team(admin)).integrations[0].grants.length, 1);
  const c = await member("deploy", "POST", { ...bundle(slug, ["balance"]), mode: "draft", version: 1 });
  await replace("Another route", "/v2/reports");
  await grant(admin, slug, ["balance"]);
  assert.equal((await review(c.revisionId)).actions[0].status, "changed");
  const rejected = await member("revisions/" + c.revisionId + "/promote", "POST", { version: 1 }, 409);
  assert.equal(rejected.error.code, "API_CONTRACT_CHANGED");
  assert.equal((await member(path + "/runtime", "POST", api(a.revisionId, "balance"))).error.code, "API_CONTRACT_CHANGED");
  await member("deploy", "POST", { ...bundle(slug, ["balance"]), version: 1, mode: "publish" });
  const rollback = await member("revisions/" + a.revisionId + "/rollback", "POST", { version: 2 }, 409);
  assert.equal(rollback.error.code, "API_CONTRACT_CHANGED");
  assert.equal((await member(path)).version, 2);
});

test("Slack validates custom action inputs before fixtures and distinguishes confirmed, refused and uncertain sends", async t => {
  const channel = "C000000002";
  let sent = 0;
  let during = async () => {};
  const { owner, pool } = await fixture(t, { async externalApi(_def, action) {
    if (action.path === "/api/auth.test") return { ok: true, bot_id: "B001", team_id: "T001" };
    sent++;
    await during();
    return { ok: true, channel, ts: "1.01" };
  } });
  const admin = owner.request;
  const action = { name: "alerter", title: "Partager", method: "SLACK", channel };
  await admin("integrations", "POST", { label: "Alerts", key: "xoxb-" + random(),
    definition: { kind: "slack", actions: [action] } });
  const project = (slug: string, key: string, result = { sent: true }) => {
    const input = bundle(slug, ["alerter"]);
    return { ...input, mode: "draft", assets: { "index.html": Buffer.from(
      '<script src="/sdk.js"></script><script>milk.api.call("alerter", {' + key + ':"Test"})</script>').toString("base64") },
      source: { ...input.source, "milk/fixtures.json": encode({ $api: { alerter: result } }) } };
  };
  const draft = await admin("deploy", "POST", project("first", "message"));
  const runtime = (id: string, input = { text: "Hello" } as object) => admin("apps/first/runtime", "POST", api(id, "alerter", input));
  assert.equal(draft.diagnostics[0].code, "API_INPUT");
  assert.match(draft.diagnostics[0].message, /text/);
  assert.equal((await runtime(draft.revisionId, { message: "Bad" })).error.code, "API_INPUT");
  const bad = await admin("deploy", "POST", { ...project("first", "text", { sent: false }), version: 0 });
  assert.equal((await runtime(bad.revisionId)).error.code, "API_FIXTURE");
  const corrected = await admin("deploy", "POST", { ...project("first", "text"), version: 0 });
  assert.equal((await runtime(corrected.revisionId)).data.sent, true);
  assert.equal(sent, 0);
  await admin("deploy", "POST", project("second", "text"));
  await grant(admin, "first", ["alerter"]);
  await admin("revisions/" + draft.revisionId + "/promote", "POST", { version: 0 }, 400);
  const { revisionId } = await admin("revisions/" + corrected.revisionId + "/promote", "POST", { version: 0 });
  during = () => grant(admin, "second", ["alerter"]);
  assert.equal((await runtime(revisionId)).data.sent, true);
  during = async () => { throw new Error("Unconfirmed"); };
  assert.equal((await runtime(revisionId)).error.code, "API_OUTCOME_UNKNOWN");
  during = () => grant(admin, "first", []);
  assert.equal((await runtime(revisionId)).data.sent, true);
  assert.equal((await runtime(revisionId)).error.code, "API_NOT_CONNECTED");
  assert.equal(sent, 3);
  assert.deepEqual((await pool.query("select outcome from milk.api_events order by created_at")).rows.map(r => r.outcome),
    ["confirmed", "unknown", "confirmed"]);
});
