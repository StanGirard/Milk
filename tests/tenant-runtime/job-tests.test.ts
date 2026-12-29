import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ApiCatalog, type HttpIntegration, type Job, type JobTests, type TestedJob,
} from "../../packages/core/src/index.js";
import { ServiceError } from "../../apps/server/src/services/common.js";
import { runDue } from "../../apps/server/src/jobs/runner.js";
import { fixture, project, random } from "./fixture.js";

const encode = (input: unknown) => Buffer.from(JSON.stringify(input)).toString("base64");
const path = "apps/metrics";
const definition: HttpIntegration = { kind: "http", origin: "https://metrics.example", auth: "bearer",
  accept: "json-sse", actions: [
    { name: "bills", title: "Bills", method: "GET", dynamic: true, path: "/", fields: [], execution: "scheduled" },
    { name: "issues", title: "Issues", method: "POST", path: "/graphql", fields: ["query"], execution: "scheduled" },
  ] };
const apiJob: Job["action"] = { type: "api_snapshot", table: "history", api: "bills", method: "GET",
  input: { path: "/bills", query: { since: "{{yesterday}}" } }, fields: { total: "items.0.amount" } };
const scriptJob: Job["action"] = { type: "script", table: "history",
  source: { type: "api", api: "issues", method: "POST", input: { query: "{ items { amount } }" } },
  code: "return { total: data.items.reduce((n, item) => n + Number(item.amount), 0), day: today };" };
const rows: Job["action"] = { type: "script", table: "history",
  source: { type: "rows", table: "orders", columns: ["amount", "paid"], limit: 25 },
  code: `if (rows.some(row => Object.keys(row).length !== 2)) throw Error()
    return { total: rows.filter(x => x.paid).reduce((sum, item) => sum + item.amount, 0), day: today }` };
const tables = {
  history: { visibility: "report", columns: { total: "number", day: "text", detail: "json" } },
  orders: { visibility: "team", columns: { amount: "number", paid: "boolean", email: "text" } },
  personal: { visibility: "personal", columns: { amount: "number", paid: "boolean" } },
};
function bundle(actions: Record<string, Job["action"]>, api: string[] = []) {
  const pkg = project("metrics");
  const jobs = Object.fromEntries(Object.entries(actions).map(([name, action]) =>
    [name, { action, cron: "0 * * * *", timezone: "Europe/Paris" }]));
  const manifest = { ...pkg.manifest, services: { ...pkg.manifest.services, api, jobs } };
  return { ...pkg, manifest, mode: "draft", source: {
    ...pkg.source, "milk.yaml": encode(manifest), "schema.yaml": encode({ tables }),
  } };
}

type Session = Awaited<ReturnType<typeof fixture>>["owner"]["request"];
async function grant(request: Session) {
  const { management }: ApiCatalog = await request("integrations");
  const [{ id, revision }] = management!.integrations;
  await request("integrations/" + id + "/apps/metrics", "PUT",
    { revision, appId: management!.apps[0].id, allow: ["bills", "issues"] });
}

function checks(request: Session, id: string) {
  const url = path + "/job-tests/" + id;
  const list = (): Promise<JobTests> => request(url);
  const check = async (name: string) => {
    const { tests, version } = await list();
    const item = tests.find(t => t.name === name)!;
    return { item, accept: { stamp: item.stamp, version, confirm: true } };
  };
  const submit = async (name: string, post = false): Promise<TestedJob> => {
    const { accept } = await check(name);
    return request(url + "/" + name, "POST", { ...accept, ...(post && { confirmPost: true }) });
  };
  return { url, list, check, submit };
}

test("owner CLI can test a draft and select live schedules with explicit, scoped intents", async t => {
  let calls = 0;
  const { owner: { request }, app, invite } = await fixture(t, { async externalApi() {
    calls++;
    return { items: [{ amount: 3141 }] };
  } });
  await request("integrations", "POST", { definition, label: "Reports", key: random() });
  const { revisionId } = await request("deploy", "POST", bundle({ fetch_bills: apiJob, script: scriptJob }, ["bills", "issues"]));
  await grant(request);
  const editor = await invite("editor");
  await request(path + "/members/" + editor.id, "PUT", { role: "editor" });
  const { token } = await request("tokens", "POST", { name: "Agent" });
  const second = await editor.request("tokens", "POST", { name: "Other" });
  const call = (uri: string, method: string, intent: string, data?: object, bearer = token, headers = {}) =>
    app.request("https://milk.example/api/" + path + uri, { method, headers: { authorization: "Bearer " + bearer,
      "content-type": "application/json", "X-Milk-Job-Intent": intent, ...headers }, body: JSON.stringify(data) });
  const url = "/job-tests/" + revisionId;
  const read = async (bearer = token) => (await (await call(url, "GET", "test", undefined, bearer)).json() as JobTests).tests.find(t => t.name === "fetch_bills")!;
  assert.ok(!(await read(second.token)).stamp);
  const input = { stamp: (await read()).stamp, version: 0, confirm: true };
  const run = url + "/fetch_bills";
  assert.equal((await call(run, "POST", "test", input, second.token)).status, 403);
  const result = await call(run, "POST", "test", input);
  assert.equal(result.status, 200);
  const test = await result.json();
  assert.equal(test.test.status, "passed");
  assert.doesNotMatch(JSON.stringify(test), /3141|stamp|target/);
  assert.equal((await call(run, "POST", "test", input)).status, 409);
  await request("revisions/" + revisionId + "/promote", "POST", { version: 0 });
  const toggle = { version: 1, enabled: true };
  const job = "/jobs/script";
  assert.equal((await call(job, "PATCH", "enable", toggle)).status, 403);
  assert.equal((await call(job, "PATCH", "disable", toggle)).status, 403);
  assert.equal((await call(job, "PATCH", "enable-post", toggle, second.token)).status, 403);
  assert.equal((await call(job, "PATCH", "enable-post", toggle, token, { origin: "https://milk.example" })).status, 403);
  assert.equal((await call(job, "PATCH", "enable-post", toggle)).status, 200);
  assert.equal((await call(job + "/run", "POST", "test", { version: 1 })).status, 403);
  assert.equal((await call(job, "PATCH", "disable", { ...toggle, enabled: false })).status, 200);
  assert.equal((await call("/jobs/fetch_bills", "PATCH", "enable", toggle)).status, 200);
  assert.equal(calls, 1);
});

test("owner can test a real draft request without publishing or writing and still publish after failures", async t => {
  const key = random();
  let calls = 0;
  let reply: unknown = { items: [{ amount: "private response" }] };
  const { owner: { request }, app, pool, invite } = await fixture(t, { async externalApi(def, op, stored, input) {
    calls++;
    assert.ok(stored === key && def.accept === "json-sse");
    assert.equal(op.name, "bills");
    assert.equal(input.path, "/bills");
    if (reply instanceof Error) throw reply;
    return reply;
  } });
  await request("integrations", "POST", { definition, label: "Reports", key });
  const { revisionId } = await request("deploy", "POST", bundle({ fetch_bills: apiJob, script: scriptJob }, ["bills", "issues"]));
  const { check, url, list, submit } = checks(request, revisionId);
  assert.equal((await check("script")).item.unavailable, "access");
  await grant(request);
  const first = await check("fetch_bills");
  assert.equal(first.item.status, "untested");
  assert.deepEqual(first.item.target, { method: "GET", url: "https://metrics.example/bills", stream: true });
  assert.equal(calls, 0);
  const { token } = await request("tokens", "POST", { name: "Agent" });
  const cli = (send = false) => app.request("https://milk.example/api/" + url + (send ? "/fetch_bills" : ""), {
    method: send ? "POST" : "GET", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    ...(send && { body: JSON.stringify(first.accept) }),
  });
  assert.equal((await cli(true)).status, 403);
  const run = url + "/fetch_bills";
  await request(run, "POST", { ...first.accept, input: { path: "/elsewhere" } }, 400);
  await request(run, "POST", { ...first.accept, version: 1 }, 409);
  await request(run, "POST", { ...first.accept, confirm: false }, 400);
  await request(url + "/script", "POST", { ...first.accept, confirmPost: true }, 409);
  assert.equal(calls, 0);
  const bad: TestedJob = await request(run, "POST", first.accept);
  assert.equal(bad.test.status, "failed");
  assert.deepEqual(bad.test.result, { ok: false, error: "JOB_FIELDS",
    detail: { column: "total", path: "items.0.amount", expected: "number", actual: "text" } });
  assert.ok(!JSON.stringify(bad).includes("private response"));
  const shared: JobTests = await (await cli()).json();
  assert.equal(shared.tests.find(test => test.name === "fetch_bills")?.status, "failed");
  assert.doesNotMatch(JSON.stringify(shared), /metrics\.example|stamp|target|private response/);
  assert.ok(!JSON.stringify(await list()).includes(key));
  await request(run, "POST", first.accept, 409);
  assert.equal(calls, 1, "replaying a confirmation does not dispatch twice");
  reply = { items: [{ amount: 9219 }] };
  const success = await submit("fetch_bills");
  assert.equal(success.test.status, "passed");
  assert.deepEqual(success.sample, [{ name: "total", value: 9219 }]);
  assert.ok(!JSON.stringify(await list()).includes("9219"));
  const saved = await pool.query("select * from milk.job_tests");
  assert.ok(!JSON.stringify(saved.rows).includes(key));
  assert.doesNotMatch(JSON.stringify(saved.rows[0].result), /9219|private response/);
  reply = new ServiceError(400, "API_HTTP_406");
  assert.deepEqual((await submit("fetch_bills")).test.result, { ok: false, error: "JOB_HTTP_406" });
  assert.equal((await request(path + "/review/" + revisionId)).canPublish, true);
  assert.equal((await pool.query("select from milk.job_runs")).rowCount, 0);
  assert.equal((await pool.query("select from milk.jobs")).rowCount, 0);
  await request("revisions/" + revisionId + "/promote", "POST", { version: 0 });
  assert.equal((await check("fetch_bills")).item.status, "stale");
  assert.equal((await request(path + "/data/history?limit=100")).rows.length, 0);
  const editor = await invite("editor");
  await request(path + "/members/" + editor.id, "PUT", { role: "editor" });
  const view = await checks(editor.request, revisionId).list();
  assert.doesNotMatch(JSON.stringify(view), /metrics\.example|stamp|target/);
  const { accept } = await check("fetch_bills");
  await editor.request(run, "POST", accept, 403);
  await request(path + "/jobs/fetch_bills", "PATCH", { enabled: true, version: 1 });
  const previous = await request(path + "/jobs");
  reply = { items: [{ amount: 0 }] };
  assert.equal((await submit("fetch_bills")).test.status, "passed");
  assert.deepEqual(await request(path + "/jobs"), previous);
  assert.equal((await request(path + "/data/history?limit=100")).rows.length, 0);
  assert.equal((await pool.query("select from milk.audit where action='job.test'")).rowCount, 4);
  assert.equal(calls, 4);
});

test("POST script tests use a single explicit dispatch, report uncertainty and invalidate changed access", async t => {
  let calls = 0;
  let effect = async () => {};
  const { owner: { request }, pool, jobContext } = await fixture(t, { async externalApi(_def, op) {
    calls++;
    assert.equal(op.method, "POST");
    await effect();
    return { items: [{ amount: "7.5" }, { amount: 3 }] };
  } });
  await request("integrations", "POST", { definition, label: "Reports", key: random() });
  const { revisionId } = await request("deploy", "POST", bundle({ script: scriptJob }, ["issues"]));
  await grant(request);
  const { check, url, submit } = checks(request, revisionId);
  const endpoint = url + "/script";
  const { accept } = await check("script");
  await request(endpoint, "POST", accept, 400);
  assert.equal(calls, 0);
  const confirm = { ...accept, confirmPost: true };
  effect = async () => {
    assert.equal((await check("script")).item.status, "running");
    await request(endpoint, "POST", confirm, 409);
  };
  const response: TestedJob = await request(endpoint, "POST", confirm);
  assert.equal(response.test.status, "passed");
  assert.deepEqual(response.sample, [{ name: "total", value: 10.5 }]);
  assert.equal(calls, 1);
  effect = async () => { throw Error("offline"); };
  assert.equal((await submit("script", true)).test.status, "unknown");
  assert.equal(calls, 2);
  const rotate = async () => {
    const { management }: ApiCatalog = await request("integrations");
    const [{ id, revision }] = management!.integrations;
    await request("integrations/" + id, "PUT", { revision, key: random() });
  };
  const previous = (await check("script")).accept;
  await rotate();
  assert.equal((await check("script")).item.status, "stale");
  await request(endpoint, "POST", { ...previous, confirmPost: true }, 409);
  assert.equal(calls, 2);
  effect = rotate;
  const raced = await submit("script", true);
  assert.equal(raced.test.status, "stale");
  assert.deepEqual(raced.sample, []);
  effect = async () => {};
  await request("revisions/" + revisionId + "/promote", "POST", { version: 0 });
  await request(path + "/jobs/script", "PATCH", { enabled: true, version: 1 });
  await pool.query("update milk.jobs set next_run=now()-interval '2 minutes'");
  effect = async () => {
    const name = path + "/jobs/script/run";
    assert.equal((await request(name, "POST", { version: 1 }, 409)).error.code, "JOB_BUSY");
    assert.equal(await runDue(pool, jobContext), undefined);
  };
  assert.equal((await submit("script", true)).test.status, "passed");
  assert.equal(calls, 4);
  assert.equal((await request(path + "/jobs")).runs.length, 0);
  effect = async () => {};
  const runs = await Promise.all([runDue(pool, jobContext), runDue(pool, jobContext)]);
  assert.equal(runs.filter(record => record?.rows === 1).length, 1);
  assert.equal(calls, 5);
  assert.equal((await request(path + "/data/history?limit=100")).rows[0].total, 10.5);
  assert.equal((await request(path + "/jobs")).runs.length, 1);
  assert.equal(await runDue(pool, jobContext), undefined);
});

test("script projections read only the selected environment and columns, and write only on real runs", async t => {
  const { owner: { request }, pool, jobContext } = await fixture(t);
  for (const action of [
    { ...rows, code: "return { total: ;" }, { ...rows, code: "const x=1;" },
    { ...rows, table: "orders" },
    { ...rows, source: { ...rows.source, type: "rows", columns: ["user_id"], table: "orders", limit: 1 } },
    { ...rows, source: { type: "rows", table: "personal", columns: ["paid"], limit: 1 } },
    scriptJob,
  ]) {
    const result = await request("deploy", "POST", { ...bundle({ invalid: action as Job["action"] }), mode: undefined }, 400);
    assert.match(result.error.message, /INVALID_JOB/);
  }
  const { revisionId } = await request("deploy", "POST", bundle({
    calculate: rows,
    insert_row: { type: "insert", table: "orders", values: { amount: 5, paid: true } },
    update_row: { type: "update", table: "orders", where: { paid: true }, values: { paid: false } },
    constant: { type: "script", table: "history", code: "return {total: 42, detail: {day: today}};" },
    failed: { type: "script", table: "history", code: "return { total: 'wrong' }" },
    broken: { type: "script", table: "history", code: "const sample = {};\nreturn { total: sample.private.name };" },
  }));
  const { submit } = checks(request, revisionId);
  const query = async (args: object) => {
    const result = await request(path + "/runtime", "POST", { revisionId, request: { id: "data", op: "db.query", args } });
    assert.ok(result.ok, result.error?.code);
    return result.data;
  };
  await query({ table: "orders", action: "insert", values: [{ paid: true, amount: 12 }, { paid: false, amount: 15 }] });
  assert.deepEqual((await submit("calculate")).sample, [{ name: "total", value: 12 }]);
  assert.deepEqual((await submit("constant")).sample, [{ name: "total", value: 42 }]);
  assert.equal((await submit("failed")).test.status, "failed");
  assert.deepEqual((await submit("broken")).test.result, { ok: false, error: "JOB_SCRIPT", fault: { line: 2, type: "TypeError" } });
  assert.equal((await submit("insert_row")).test.status, "passed");
  assert.deepEqual((await submit("update_row")).test.result, { ok: true, rows: 1, columns: ["paid"] });
  assert.equal((await query({ table: "orders", action: "select" })).length, 2);
  assert.deepEqual((await submit("calculate")).sample, [{ name: "total", value: 12 }]);
  assert.equal((await query({ table: "history", action: "select" })).length, 0);
  assert.equal((await request(path + "/review/" + revisionId)).canPublish, true);
  await request("revisions/" + revisionId + "/promote", "POST", { version: 0 });
  assert.deepEqual((await submit("calculate")).sample, [{ name: "total", value: 0 }]);
  await query({ table: "orders", action: "insert", values: [{ paid: true, amount: 87 }] });
  assert.equal((await request(path + "/jobs/calculate/run", "POST", { version: 1 })).rows, 1);
  assert.equal((await request(path + "/jobs/failed/run", "POST", { version: 1 })).error, "JOB_FIELDS");
  assert.deepEqual((await query({ table: "history", action: "select" })).map((row: {total: number}) => row.total), [87]);
  await request(path + "/jobs/calculate", "PATCH", { version: 1, enabled: true });
  await pool.query("update milk.jobs set next_run=now()-interval '1 minute' where name='calculate'");
  assert.equal((await runDue(pool, jobContext))?.rows, 1);
});
