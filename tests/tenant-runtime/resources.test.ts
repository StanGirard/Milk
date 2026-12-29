import assert from "node:assert/strict";
import { test } from "node:test";
import type { Output } from "../../packages/core/src/index.js";
import { fixture, project, random } from "./fixture.js";

test("the browser inventory separates secrets, team variables, project overrides and draft values", async t => {
  const { app, owner, invite, pool } = await fixture(t);
  const admin = owner.request;
  const builder = await invite("builder");
  const member = builder.request;
  const other = await invite("other");
  const { revisionId: a } = await admin("deploy", "POST", project("first"));
  const { revisionId: b } = await member("deploy", "POST", project("second"));
  const { revisionId: draft } = await member("deploy", "POST", { ...project("second"), version: 1, mode: "draft" });
  const inventory = (load = admin): Promise<Output<"resources">> => load("resources");
  const projects = (await inventory()).projects;
  const second = projects.find(p => p.slug === "second")!;
  const selected = [{ id: second.id, ownerId: second.ownerId }];
  const name = "SITE_TITLE";
  const path = "variables/" + name;
  const key = random();
  const local = { value: "Ventes", previewValue: "Aperçu" };
  const shared = { ...local, allowed: selected };
  async function env(client: typeof admin, slug: string, revisionId: string) {
    return (await client("apps/" + slug + "/runtime", "POST", {
      revisionId, request: { id: "var", op: "env.get", args: { name } },
    })).data;
  }
  await member(path, "PUT", shared, 403);
  await admin("variables/SECRET", "PUT", shared, 400);
  await admin(path, "PUT", { ...shared, previewValue: "sk_test_" + random() }, 400);
  await admin(path, "PUT", { ...shared, allowed: [{ id: second.id, ownerId: owner.id }] }, 409);
  await admin(path, "PUT", shared);
  await admin(path, "PUT", shared, 409);
  await admin("secrets", "POST", { name, value: key }, 409);
  await admin("secrets", "POST", { name: "PROVIDER", value: key });
  await admin("variables/PROVIDER", "PUT", shared, 409);
  await admin("secrets", "POST", { app: "first", name: "ONLY_FIRST", value: key });
  await member("secrets", "POST", { app: "second", name: "ONLY_SECOND", value: key });
  await admin("integrations", "POST", { label: "Legacy", key, definition: {
    kind: "http", origin: "https://provider.example", auth: "bearer",
    actions: [{ name: "balance", title: "Solde", method: "GET", path: "/v1/balance", fields: [] }],
  } });
  const root = await inventory();
  assert.equal(root.admin, true);
  assert.deepEqual(root.owned, ["first"]);
  assert.deepEqual(root.secrets.map(s => [s.name, s.app]), [["PROVIDER", undefined], ["ONLY_FIRST", "first"]]);
  assert.deepEqual(root.serviceKeys, [{ label: "Legacy", service: "api" }]);
  assert.deepEqual(root.variables[0].allowed, [second.id]);
  assert.ok(!JSON.stringify(root).includes(key));
  const owned = await inventory(member);
  assert.equal(owned.admin, false);
  assert.deepEqual(owned.owned, ["second"]);
  assert.deepEqual(owned.secrets.map(s => s.name), ["ONLY_SECOND"]);
  assert.deepEqual(owned.serviceKeys, []);
  assert.deepEqual(owned.variables, root.variables);
  assert.deepEqual((await inventory(other.request)).variables, []);
  assert.equal(await env(admin, "first", a), null);
  assert.equal(await env(member, "second", b), "Ventes");
  assert.equal(await env(member, "second", draft), "Aperçu");
  const { token } = await admin("tokens", "POST", { name: "Reader" });
  const headers = { authorization: "Bearer " + token };
  assert.equal((await app.request("https://milk.example/api/resources", { headers })).status, 403);
  const config = await (await app.request("https://milk.example/api/apps/first/config", { headers })).json();
  assert.equal(config.secrets, undefined);
  const override = "apps/second/" + path;
  await member(override, "PUT", { value: "Local" });
  assert.equal(await env(member, "second", b), "Local");
  assert.equal(await env(member, "second", draft), null);
  const revision = (await inventory(member)).variables.find(v => v.app === "second")!.revision;
  await member(override, "DELETE", { revision });
  assert.equal(await env(member, "second", b), "Ventes");
  await member("secrets", "POST", { app: "second", name, value: key });
  assert.equal(await env(member, "second", b), null);
  assert.deepEqual((await member("apps/second/config")).variables, []);
  const secret = (await inventory(member)).secrets.find(s => s.name === name)!;
  await member("secrets/" + secret.id, "DELETE", { app: "second", revision: secret.revision });
  await member("apps/second/transfer", "POST", { userId: other.id });
  assert.equal(await env(other.request, "second", b), null);
  assert.deepEqual((await inventory()).variables[0].allowed, []);
  await admin(path, "PUT", { ...shared, revision: root.variables[0].revision, allowed: null }, 409);
  const fresh = (await inventory()).variables[0].revision;
  await admin(path, "PUT", { value: "Partagé", revision: fresh, allowed: null });
  const { revisionId: c } = await member("deploy", "POST", project("third"));
  assert.equal(await env(member, "third", c), "Partagé");
  assert.equal(await env(admin, "first", a), "Partagé");
  assert.equal((await inventory()).variables[0].allowed, null);
  await admin(path, "DELETE", { revision: fresh }, 409);
  await admin(path, "DELETE", { revision: (await inventory()).variables[0].revision });
  assert.equal(await env(member, "third", c), null);
  const audit = JSON.stringify((await pool.query("select details from milk.audit")).rows);
  for (const value of ["Aperçu", "Partagé", "Ventes", key]) assert.ok(!audit.includes(value));
});

test("one-step Milk storage provisioning is a browser owner operation and never replaces an existing service", async t => {
  const { app, owner, invite, pool } = await fixture(t);
  const admin = owner.request;
  const { request } = await invite("photographer");
  const { revisionId } = await request("deploy", "POST", project("photos"));
  const path = "apps/photos/";
  const change = { version: 1, revisionId, storage: { visibility: "personal", provision: true } };
  const { token } = await request("tokens", "POST", { name: "Worker" });
  const denied = await app.request("https://milk.example/api/" + path + "drafts", {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(change),
  });
  assert.equal(denied.status, 403);
  await admin(path + "drafts", "POST", change, 404);
  assert.equal((await request(path + "services")).storage.configured, false);
  const draft = await request(path + "drafts", "POST", change);
  assert.equal((await request(path + "services")).storage.configured, true);
  assert.equal((await request(path + "services")).storage.visibility, undefined);
  await request(path + "drafts", "POST", change, 409);
  assert.equal((await pool.query("select from milk.audit where action='storage.put'")).rowCount, 1);
  await request("revisions/" + draft.revisionId + "/promote", "POST", { version: 1 });
  assert.deepEqual((await request(path + "checkout")).manifest.services.storage, { visibility: "personal" });
  assert.equal((await request(path + "services")).storage.enabled, true);
  await request(path + "services", "PATCH", { service: "storage", enabled: false });
  await request(path + "drafts", "POST", { ...change, version: 2, revisionId: draft.revisionId }, 409);
  assert.equal((await request(path + "services")).storage.enabled, false);
});
