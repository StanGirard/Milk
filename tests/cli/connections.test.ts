import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import { build } from "esbuild";
import type { AppConfig, HttpIntegration } from "../../packages/core/src/index.js";
import { kitDefine } from "../../scripts/kit.mjs";
import { fixture, project, random } from "../tenant-runtime/fixture.js";

const execute = promisify(execFile);
const definition: HttpIntegration = {
  kind: "http", origin: "https://provider.example", auth: "x-api-key",
  actions: [{ name: "payments", title: "Payments", method: "GET", path: "/v2/payments", fields: ["limit"] }],
};

test("the built CLI creates fixed app and dynamic team connections using only a fresh key on stdin", async t => {
  const key = random();
  let calls = 0;
  const { app, owner, invite, pool } = await fixture(t, { async externalApi(def, op, credential, input) {
    calls++;
    assert.ok(credential === key);
    assert.equal(def.origin, "https://provider.example");
    assert.equal(op.name, "accounts");
    assert.deepEqual(input, { path: "/v2/accounts" });
    return { count: 8 };
  } });
  const member = await invite("builder");
  const manifest = { app: "report", frontend: "web", services: { api: ["accounts"] } };
  const { revisionId } = await member.request("deploy", "POST", {
    manifest, mode: "draft", assets: project("report").assets,
    source: { "milk.yaml": Buffer.from(JSON.stringify(manifest)).toString("base64") },
  });
  await owner.request("deploy", "POST", project("other"));
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const cwd = mkdtempSync(join(tmpdir(), "milk-connections-"));
  const stage = mkdtempSync(resolve("node_modules/.milk-connections-"));
  t.after(() => {
    rmSync(cwd, { force: true, recursive: true });
    rmSync(stage, { force: true, recursive: true });
  });
  const cli = join(stage, "cli.mjs");
  await build({
    entryPoints: ["packages/cli/src/index.ts"], outfile: cli, define: kitDefine(),
    bundle: true, packages: "external", platform: "node", target: "node22", format: "esm",
  });
  const { token: admin } = await owner.request("tokens", "POST", { name: "Automation" });
  const { token: builder } = await member.request("tokens", "POST", { name: "Automation" });
  async function create(token: string, args: string[], error?: string, input = key + "\n") {
    const processCall = execute(process.execPath, [cli, "connections", "create", ...args, "--json"], {
      cwd, env: { PATH: process.env.PATH, HOME: cwd, MILK_ORIGIN: origin, MILK_TOKEN: token },
    });
    processCall.child.stdin!.end(input);
    const result = await processCall.catch((reason: { stdout: string; stderr: string }) => reason);
    for (const secret of [key, token]) {
      assert.ok(!result.stdout.includes(secret) && !result.stderr.includes(secret), "credential appeared in CLI output");
    }
    const output = JSON.parse(result.stdout);
    assert.equal(output.error?.code, error);
    return output;
  }
  const args = ["metrics", "--app", "report", "--url", "https://provider.example/mcp", "--method", "post",
    "--fields", "id, jsonrpc,method,params", "--auth", "x-api-key", "--accept", "json-sse", "--execution", "scheduled"];
  await create(builder, args, "KEY_REQUIRED");
  await create(builder, [...args, "--key-stdin"], "API_KEY", key + "\n" + key);
  await create(builder, [...args, "--key-stdin"], "API_SENSITIVE_SETTING", builder);
  await create(builder, [...args, "--key-stdin", "--label", key], "API_SENSITIVE_SETTING");
  await create(builder, [...args, "--key=" + key], "USAGE");
  await create(builder, [...args, "--org"], "USAGE");
  await create(builder, [...args, "--dynamic"], "USAGE");
  await create(builder, ["bad", "--org", "--url", "https://provider.example/?token=" + key], "INVALID_URL");
  const created = await create(builder, [...args, "--key-stdin"]);
  assert.deepEqual(created.projects, ["report"]);
  assert.deepEqual(created.actions, ["metrics"]);
  assert.equal(created.scope, "app");
  const config = async (): Promise<AppConfig> => member.request("apps/report/config");
  const own = (await config()).integrations![0];
  assert.deepEqual(own.definition, {
    kind: "http", origin: "https://provider.example", auth: "x-api-key", accept: "json-sse",
    actions: [{ name: "metrics", title: "metrics", method: "POST", path: "/mcp",
      fields: ["id", "jsonrpc", "method", "params"], execution: "scheduled" }],
  });
  await create(builder, [...args, "--key-stdin"], "API_NAME_TAKEN");
  const team = ["accounts", "--org", "--url", "https://provider.example", "--dynamic",
    "--execution", "both", "--grant", "report", "--key-stdin"];
  await create(builder, team, "FORBIDDEN");
  assert.equal((await create(admin, team)).scope, "organization");
  assert.deepEqual((await config()).actions.map(a => [a.name, a.authorized, a.dynamic ?? false]).sort(),
    [["accounts", true, true], ["metrics", true, false]]);
  assert.equal((await owner.request("apps/other/config")).actions[0].authorized, false);
  assert.deepEqual(readdirSync(cwd), []);
  const fromFile = ["--definition", "routes.json", "--org", "--key-stdin"];
  writeFileSync(join(cwd, "routes.json"), JSON.stringify({ ...definition, key }));
  await create(admin, fromFile, "INVALID_CONNECTION");
  writeFileSync(join(cwd, "routes.json"), JSON.stringify(definition));
  assert.deepEqual((await create(admin, fromFile)).projects, []);
  assert.equal((await config()).actions.find(action => action.name === "payments")?.authorized, false);
  const mcp = ["tool_metrics", "--app", "report", "--url", "https://provider.example/stream", "--accept", "mcp", "--key-stdin"];
  await create(builder, mcp, "USAGE");
  await create(builder, [...mcp, "--tool", "read_metrics", "--execution", "both"], "USAGE");
  await create(builder, [...mcp, "--tool", "read_metrics", "--method", "GET"], "USAGE");
  await create(builder, [...mcp, "--tool", "read_metrics"]);
  const session = (await config()).integrations?.find(item => item.label === "tool_metrics");
  assert.deepEqual(session?.definition, {
    kind: "http", origin: "https://provider.example", auth: "bearer", accept: "mcp",
    actions: [{ name: "tool_metrics", title: "tool_metrics", method: "POST", path: "/stream", mcpTool: "read_metrics",
      fields: ["jsonrpc", "id", "method", "params"], execution: "scheduled" }],
  });
  assert.equal(calls, 0, "custom connections are never tested implicitly");
  await member.request("revisions/" + revisionId + "/promote", "POST", { version: 0 });
  const result = await member.request("apps/report/runtime", "POST", {
    revisionId, request: { id: "1", op: "api.call", args: { name: "accounts", input: { path: "/v2/accounts" } } },
  });
  assert.deepEqual(result.data, { count: 8 });
  assert.equal(calls, 1);
  const stored = await pool.query("select * from milk.integrations");
  assert.equal(stored.rowCount, 4);
  const audit = await pool.query("select details from milk.audit where action like 'api.%'");
  const metadata = JSON.stringify([stored.rows, audit.rows, await config()]);
  for (const secret of [key, admin, builder]) assert.ok(!metadata.includes(secret));
});

test("bearer connection creation preserves ownership, browser-only secrets and explicit project selection", async t => {
  const { app, owner, invite } = await fixture(t);
  const member = await invite("member");
  await owner.request("deploy", "POST", project("report"));
  await owner.request("apps/report/members/" + member.id, "PUT", { role: "editor" });
  const { token } = await owner.request("tokens", "POST", { name: "Admin" });
  const { token: editor } = await member.request("tokens", "POST", { name: "Editor" });
  const { secret } = await owner.request("secrets", "POST", { name: "HIDDEN", value: random(), returnRef: true });
  const payload = { label: "Payments", definition, key: random() };
  const request = (path: string, body?: object, bearer = token, headers = {}, method = body ? "POST" : "GET") =>
    app.request("https://milk.example/api/" + path, {
      method, headers: { authorization: "Bearer " + bearer, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const submit = (body: object, bearer = token, headers = {}) => request("integrations", body, bearer, headers);
  assert.equal((await submit({ ...payload, app: "report" }, editor)).status, 403);
  assert.equal((await submit(payload, editor)).status, 403);
  assert.equal((await submit(payload, token, { origin: "https://milk.example" })).status, 403);
  assert.equal((await submit(payload, token, { cookie: "session=unused" })).status, 403);
  assert.equal((await submit({ ...payload, key: token })).status, 400);
  const special = 'key-"special"';
  assert.equal((await submit({ ...payload, label: special, key: special })).status, 400);
  assert.equal((await submit({ ...payload, key: undefined, secret })).status, 403);
  assert.equal((await owner.request("integrations")).management.secrets[0].destination, null);
  const path = "integrations/targets/report";
  assert.equal((await request(path, undefined, editor)).status, 403);
  const target = await (await request(path)).json();
  assert.deepEqual(Object.keys(target).sort(), ["id", "ownerId"]);
  await owner.request("apps/report/transfer", "POST", { userId: member.id });
  assert.equal((await submit({ ...payload, projects: [target] })).status, 409);
  assert.equal((await owner.request("integrations")).management.integrations.length, 0);
  assert.equal((await submit(payload)).status, 200);
  const [service] = (await owner.request("integrations")).management.integrations;
  const change = { revision: service.revision };
  assert.equal((await request("integrations/" + service.id, { ...change, enabled: false }, token, {}, "PUT")).status, 403);
  assert.equal((await request("integrations/" + service.id, change, token, {}, "DELETE")).status, 403);
  assert.equal((await request("integrations/" + service.id + "/apps/report", {
    ...change, appId: target.id, allow: ["payments"],
  }, token, {}, "PUT")).status, 403);
  assert.equal((await request("secrets", { name: "NEW", value: random() })).status, 403);
  assert.equal((await (await request("integrations")).json()).management, undefined);
});
