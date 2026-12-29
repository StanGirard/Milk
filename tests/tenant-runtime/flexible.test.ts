import assert from "node:assert/strict";
import { test } from "node:test";
import { MockAgent, MockClient } from "undici";
import { externalApi } from "../../apps/server/src/integrations/http.js";
import { type ApiCatalog, type HttpIntegration, IntegrationSchema } from "../../packages/core/src/index.js";
import { fixture, project, random } from "./fixture.js";

const definition: HttpIntegration = {
  kind: "http", origin: "https://metrics.example", auth: "authorization",
  actions: [
    { name: "stats", title: "Stats", method: "GET", path: "/", dynamic: true, fields: [], execution: "both" },
    { name: "graphql", title: "GraphQL", method: "POST", path: "/", dynamic: true, fields: [], execution: "scheduled" },
  ],
};

test("a flexible request fixes the host and credential, separates query and body, and refuses invalid choices", async t => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(() => agent.close());
  const key = random();
  const response = { headers: { "content-type": "application/json" } };
  let requests = 0;
  const call = externalApi(url => {
    assert.equal(url.origin, definition.origin);
    const client = new MockClient(url.origin, { agent });
    if (++requests === 1) {
      client.intercept({
        method: "GET", path: "/v1/items?filter=caf%C3%A9%26th%C3%A9&limit=5", headers: { authorization: key },
      }).reply(200, { count: 15 }, response);
    } else {
      client.intercept({
        method: "POST", path: "/graphql?page=2", headers: { authorization: key, "content-type": "application/json" },
        body: JSON.stringify({ query: "{ count }", variables: {} }),
      }).reply(200, { count: 20 }, response);
    }
    return client;
  });
  const [get, post] = definition.actions;
  assert.deepEqual(await call(definition, get, key, {
    path: "/v1/items", query: { filter: "café&thé", limit: 5 },
  }), { count: 15 });
  assert.deepEqual(await call(definition, post, key, {
    path: "/graphql", query: { page: 2 }, body: { query: "{ count }", variables: {} },
  }), { count: 20 });
  for (const path of ["https://other.example/", "//other.example/", "/v1/../other", "/x?query", "/x#anchor", "", "/a\\b"]) {
    await assert.rejects(call(definition, get, key, { path }), /API_INPUT/);
  }
  await assert.rejects(call(definition, get, key, { path: "/", body: {} }), /API_INPUT/);
  await assert.rejects(call(definition, post, key, { path: "/", body: [1] }), /API_INPUT/);
  await assert.rejects(call(definition, post, key, { path: "/", headers: {} }), /API_INPUT/);
  await assert.rejects(call(definition, get, key, { path: "/", query: { nested: {} } }), /API_INPUT/);
  assert.equal(requests, 2);
  assert.equal(IntegrationSchema.safeParse({ ...definition, actions: [{ ...get, path: "/x" }] }).success, false);
});

test("reusing an organization secret grants selected app IDs and enforces the browser boundary", async t => {
  const key = random();
  let calls = 0;
  const { owner, invite } = await fixture(t, { async externalApi(_def, action, saved, input) {
    calls++;
    assert.ok(saved === key);
    assert.equal(action.name, "stats");
    return input.path === "/echo" ? { key: saved } : { count: 88 };
  } });
  const admin = owner.request;
  const builder = (await invite("builder")).request;
  const deploy = async (slug: string) => {
    const { assets } = project(slug);
    const manifest = { app: slug, frontend: "web", services: { api: ["stats", "graphql"] } };
    return builder("deploy", "POST", { manifest, assets, source: {
      "milk.yaml": Buffer.from(JSON.stringify(manifest)).toString("base64"),
    }, mode: "draft" });
  };
  const draft = await deploy("metrics");
  const other = await deploy("another");
  await admin("secrets", "POST", { name: "METRICS_KEY", value: key });
  const catalog: ApiCatalog = await admin("integrations");
  const { apps, secrets: [secret] } = catalog.management!;
  const { id, ownerId } = apps.find(app => app.slug === "metrics")!;
  const input = { label: "Metrics", definition, secret: { id: secret.id, revision: secret.revision } };
  await admin("integrations", "POST", { ...input, projects: [{ id, ownerId: "previous-owner" }] }, 409);
  await admin("integrations", "POST", { ...input, projects: [{ id, ownerId }] });
  assert.equal(calls, 0);
  assert.deepEqual((await admin("integrations")).management.integrations[0].grants,
    [{ appId: id, allow: ["graphql", "stats"] }]);
  assert.equal((await builder("integrations")).actions.find((a: {name: string}) => a.name === "graphql").execution, "scheduled");
  const run = (name: string, input: object = { path: "/stats" }) =>
    builder("apps/metrics/runtime", "POST", { revisionId: draft.revisionId,
      request: { id: "get", op: "api.call", args: { name, input } } });
  assert.equal((await run("graphql")).error.code, "API_SCHEDULED_ONLY");
  await builder("revisions/" + other.revisionId + "/promote", "POST", { version: 0 }, 409);
  await builder("revisions/" + draft.revisionId + "/promote", "POST", { version: 0 });
  assert.equal((await run("graphql")).error.code, "API_SCHEDULED_ONLY");
  assert.equal((await run("stats", { path: "/stats", headers: { test: "value" } })).error.code, "API_INPUT");
  assert.equal((await run("stats", { path: "https://elsewhere.example" })).error.code, "API_INPUT");
  assert.equal(calls, 0);
  assert.deepEqual((await run("stats")).data, { count: 88 });
  const echo = await run("stats", { path: "/echo" });
  assert.ok(echo.error && !JSON.stringify(echo).includes(key));
  assert.equal(calls, 2);
});
