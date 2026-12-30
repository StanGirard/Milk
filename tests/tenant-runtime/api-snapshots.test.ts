import assert from "node:assert/strict";
import { test } from "node:test";
import { type ApiCatalog, type ApiSnapshot, type HttpIntegration, type JobRun } from "../../packages/core/src/index.js";
import { MetadataStore } from "../../apps/server/src/base/index.js";
import { begin, finish, runDue } from "../../apps/server/src/jobs/runner.js";
import { fixture, project, random } from "./fixture.js";

const origin = "https://metrics.example";
const setup: HttpIntegration = {
  kind: "http", origin, auth: "bearer", actions: [
    { name: "repository", title: "Stats", method: "GET", path: "/", dynamic: true, fields: [], execution: "scheduled" },
    { name: "linear", title: "Issues", method: "POST", path: "/", dynamic: true, fields: [], execution: "scheduled" },
    { name: "interactive", title: "Interactive", method: "GET", path: "/stats", fields: [] },
  ],
};
const action: ApiSnapshot = {
  type: "api_snapshot", api: "repository", method: "GET", table: "history",
  input: { path: "/repos/example/milk", query: { since: "{{hour_ago}}", until: "{{now}}" } },
  fields: { stars: "stargazers_count", members: "contributors.length", title: "name", active: "active", detail: "detail" },
};
const issueCount: ApiSnapshot = {
  type: "api_snapshot", api: "linear", method: "POST", table: "work",
  input: { path: "/graphql", body: { query: "query { issues { nodes { id } } }", variables: { from: "{{week_ago}}" } } },
  fields: { tickets: "data.issues.nodes.length" },
};
const data = { stargazers_count: 155, contributors: [10, 11], name: "Milk", active: true,
  detail: { aggregate: "sum", from: "unused", clock: "today", checks: [true, false] } };
const columns = { stars: "number", members: "number", title: "text", active: "boolean", detail: "json" };
const hourly = { cron: "0 * * * *", timezone: "Europe/Paris" };
const encode = (input: unknown) => Buffer.from(JSON.stringify(input)).toString("base64");
const path = "apps/dashboard-demo/jobs";
const job = path + "/hourly";

test("Studio can provision a report and hourly read in one draft on a project without a database", async t => {
  const key = random();
  let calls = 0;
  let next: unknown = data;
  let beforeReply = async () => {};
  const { pool, owner: { request: admin }, invite, jobContext, app } = await fixture(t, {
    async externalApi(definition, operation, saved, input, _beforeTool, mode) {
      assert.equal(mode, "scheduled");
      calls++;
      assert.ok(key === saved);
      assert.equal(definition.origin, origin);
      assert.equal(operation.method, "GET");
      assert.equal(input.path, "/repos/example/milk");
      const query = input.query as { since: string; until: string };
      assert.equal(Date.parse(query.until) - Date.parse(query.since), 3600000);
      await beforeReply();
      return next;
    },
  });
  const { request: build } = await invite("builder");
  const { assets } = project("dashboard-demo");
  const manifest = { app: "dashboard-demo", frontend: "web" };
  const initial = await build("deploy", "POST", { manifest, source: { "milk.yaml": encode(manifest) }, assets });
  await admin("secrets", "POST", { name: "METRICS_KEY", value: key });
  const catalog: ApiCatalog = await admin("integrations");
  const { apps: [{ id, ownerId }], secrets: [secret] } = catalog.management!;
  await admin("integrations", "POST", { definition: setup, label: "Metrics",
    secret: { id: secret.id, revision: secret.revision }, projects: [{ id, ownerId }] });
  const draft = await build("apps/dashboard-demo/drafts", "POST", {
    version: 1, revisionId: initial.revisionId, schemaChange: { type: "createTable", table: "history",
      visibility: "report", columns, examples: true }, api: action.api, job: { name: "hourly", definition: { ...hourly, action } },
  });
  assert.equal((await build(path)).jobs.length, 0);
  assert.equal(calls, 0, "preparing and inspecting the draft never calls the provider");
  await build("revisions/" + draft.revisionId + "/promote", "POST", { version: 1 });
  const list = async () => (await build("apps/dashboard-demo/data/history?limit=100")).rows;
  assert.deepEqual(await list(), [], "preview examples are never loaded in production");
  assert.equal((await build(path)).jobs[0].enabled, false);
  assert.equal(calls, 0);
  const { token } = await build("tokens", "POST", { name: "Automation" });
  const agent = (url: string, method: string) => app.request("https://milk.example/api/" + url, {
    method, headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: method !== "GET" ? JSON.stringify({ version: 2, ...(method === "PATCH" && { enabled: true }) }) : undefined,
  });
  assert.equal((await agent(path, "GET")).status, 200);
  assert.equal((await agent(job, "PATCH")).status, 403);
  assert.equal((await agent(job + "/run", "POST")).status, 403);
  const manual = (): Promise<JobRun> => build(job + "/run", "POST", { version: 2 });
  assert.equal((await manual()).rows, 1);
  const [sample] = await list();
  assert.equal(sample.stars, 155);
  assert.equal(sample.members, 2);
  assert.equal(sample.active, true);
  assert.equal(sample.title, "Milk");
  assert.deepEqual(sample.detail, data.detail, "structured data must not be interpreted as a job expression");
  assert.equal((await build(path)).jobs[0].nextRun, null);
  const activate = (expected = 200) => build(job, "PATCH", { enabled: true, version: 2 }, expected);
  await activate();
  const scheduled = (await build(path)).jobs[0].nextRun;
  assert.match(scheduled, /:00:00\.000Z$/);
  await pool.query("update milk.jobs set next_run=date_trunc('hour',now())");
  const tick = () => runDue(pool, jobContext);
  assert.equal(await runDue(pool), undefined);
  const runs = (await Promise.all([tick(), tick(), tick()])).filter(Boolean);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.rows, 1);
  assert.equal(calls, 2);
  assert.equal((await list()).length, 2);
  for (next of [{}, { ...data, name: null }, { ...data, stargazers_count: "155" }]) {
    assert.equal((await manual()).error, "JOB_FIELDS");
  }
  next = { ...data, detail: "x".repeat(65536) };
  assert.equal((await manual()).error, "JOB_SIZE");
  next = { ...data, errors: [{ message: "incomplete" }] };
  assert.equal((await manual()).error, "JOB_GRAPHQL");
  next = { ...data, detail: key };
  assert.equal((await manual()).error, "JOB_FORMAT");
  beforeReply = async () => { throw Error("offline"); };
  assert.equal((await manual()).error, "JOB_PROVIDER");
  assert.equal((await list()).length, 2);
  next = data;
  beforeReply = async () => {
    const { management }: ApiCatalog = await admin("integrations");
    const [{ id: service, revision }] = management!.integrations;
    await admin("integrations/" + service + "/apps/dashboard-demo", "PUT", { revision, appId: id, allow: [] });
  };
  assert.equal((await manual()).error, "JOB_ACCESS");
  const count = calls;
  assert.equal((await manual()).error, "JOB_ACCESS");
  assert.equal(calls, count);
  assert.equal((await list()).length, 2);
  const result = await build(path);
  assert.ok(!JSON.stringify(result).includes(key));
  assert.equal(result.jobs[0].enabled, false);
  assert.equal((await activate(409)).error.code, "API_NOT_CONNECTED");
});

test("GraphQL snapshots validate scheduled use and never replay a POST after losing its lease", async t => {
  let calls = 0;
  let beforeReply = async () => {};
  const { pool, owner: { request }, jobContext } = await fixture(t, { async externalApi(_def, operation, _key, input, _beforeTool, mode) {
    assert.equal(mode, "scheduled");
    calls++;
    assert.equal(operation.method, "POST");
    assert.equal(input.path, "/graphql");
    const body = input.body as { variables: { from: string } };
    assert.match(body.variables.from, /^\d{4}-\d{2}-\d{2}$/);
    await beforeReply();
    return { data: { issues: { nodes: [{ id: 1 }, { id: 2 }] } } };
  } });
  await request("integrations", "POST", { label: "Tickets", key: random(), definition: setup });
  const bundle = (current: ApiSnapshot, names = [current.api]) => {
    const input = project("dashboard-demo");
    const jobs = { hourly: { ...hourly, action: current } };
    const tables = { work: { visibility: "report", columns: { tickets: "number" } },
      shared: { visibility: "team", columns: { tickets: "number" } } };
    const manifest = { ...input.manifest, services: { ...input.manifest.services, jobs, api: names } };
    return { ...input, manifest, mode: "draft", source: {
      ...input.source, "milk.yaml": encode(manifest), "schema.yaml": encode({ tables }),
    } };
  };
  for (const bad of [bundle(issueCount, []), bundle({ ...issueCount, table: "shared" }),
    bundle({ ...issueCount, fields: { bad: "count" } }), bundle({ ...issueCount, input: { path: "{{unknown}}" } })]) {
    const result = await request("deploy", "POST", { ...bad, mode: undefined }, 400);
    assert.match(result.error.message, /INVALID_JOB/);
  }
  for (const invalid of [{ ...issueCount, api: "interactive", method: "GET" as const },
    { ...issueCount, method: "GET" as const }, { ...issueCount, input: {} }]) {
    const refused = await request("deploy", "POST", { ...bundle(invalid), mode: undefined }, 400);
    assert.match(refused.error.message, /INVALID_JOB/);
  }
  const draft = await request("deploy", "POST", bundle(issueCount));
  const { management }: ApiCatalog = await request("integrations");
  const [{ id, revision }] = management!.integrations;
  await request("integrations/" + id + "/apps/dashboard-demo", "PUT",
    { revision, appId: management!.apps[0].id, allow: ["linear"] });
  await request("revisions/" + draft.revisionId + "/promote", "POST", { version: 0 });
  assert.equal(calls, 0);
  await request(job, "PATCH", { enabled: true, version: 1 });
  const due = async () => pool.query("update milk.jobs set next_run=clock_timestamp()-interval '2 seconds'");
  await due();
  const tick = () => runDue(pool, jobContext);
  const results = await Promise.all([tick(), tick()]);
  assert.equal(results.filter(Boolean)[0]?.rows, 1);
  assert.equal(calls, 1);
  assert.equal((await request("apps/dashboard-demo/data/work?limit=100")).rows[0].tickets, 2);
  await due();
  beforeReply = async () => {
    const headers = { "X-Milk-Job-Diagnostics": "1", "X-Milk-Job-Health": "1" };
    const pending = await request(path, "GET", undefined, 200, headers);
    assert.equal(pending.runs[0].running, true);
    assert.equal(pending.health.sources[0].lastScheduled.running, true);
    assert.equal(pending.health.sources[0].lastScheduled.durationMs, undefined);
    assert.equal((await request(path)).runs[0].running, undefined, "legacy receipt");
    await pool.query("update milk.jobs set claim_until=now()-interval '1 second'");
    const expired = await request(path, "GET", undefined, 200, headers);
    assert.equal(expired.runs[0].running, undefined);
    assert.equal(expired.runs[0].error, "JOB_OUTCOME_UNKNOWN");
    assert.equal(expired.health.sources[0].lastScheduled.error, "JOB_OUTCOME_UNKNOWN");
    assert.equal(expired.health.sources[0].lastScheduled.durationMs, undefined);
    assert.equal(await tick(), undefined);
  };
  assert.equal(await tick(), undefined, "a late callback is not allowed to publish");
  assert.equal(calls, 2);
  const state = await request(path);
  assert.equal(state.runs.length, 2);
  assert.equal(state.runs[0].error, "JOB_OUTCOME_UNKNOWN");
  assert.ok(Date.parse(state.jobs[0].nextRun) > Date.now());
  assert.equal((await request("apps/dashboard-demo/data/work?limit=100")).rows.length, 1);
  beforeReply = async () => { throw Error("unconfirmed"); };
  assert.equal((await request(job + "/run", "POST", { version: 1 })).error, "JOB_OUTCOME_UNKNOWN");
  assert.equal((await request(path)).runs.length, 3);
  assert.equal(calls, 3);

  // The job was claimed but the worker has not sent the request yet.
  const pending = await new MetadataStore(pool).transaction(async db => {
    const { rows: [task] } = await db.query("select app_id,name,definition,next_run,1 as version from milk.jobs for update");
    return begin(db, task, "manual", new Date());
  });
  await request(job, "PATCH", { enabled: false, version: 1 });
  assert.equal(await finish(jobContext, pending), undefined);
  assert.equal(calls, 3, "pausing stops a request waiting to be dispatched");
});
