import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  AppCallSchema, AppExportSchema, AppImportSchema, ManifestSchema, appFixture, appInputIssue, appJobIssue, exportIssue,
  type AppExchangeCatalog, type AppExport, type AppImport, type DatabaseSchema, type GrantExchange,
  type Job, type Manifest, type RevisionReview,
} from "../../packages/core/src/index.js";
import { runDue } from "../../apps/server/src/jobs/runner.js";
import { callApp } from "../../apps/server/src/exchanges/runtime.js";
import { fixture, project, random } from "./fixture.js";

const encode = (input: unknown) => Buffer.from(JSON.stringify(input)).toString("base64");
const database: DatabaseSchema = { tables: {
  orders: { visibility: "team", columns: { net: "number", paid: "boolean", label: "text", detail: "json" } },
  totals: { visibility: "report", columns: { amount: "number" } },
  notes: { visibility: "personal", columns: { label: "text" } },
} };
const metric: AppExport = { type: "metric", aggregate: "sum", column: "net", table: "orders", where: { paid: true } };
const command: AppExport = { type: "insert", table: "orders", fields: ["label", "net", "paid"] };
const exportsByName = { revenue: metric, add_order: command };
const daily: Job = {
  cron: "0 8 * * *", timezone: "Europe/Paris",
  action: { type: "app_snapshot", table: "totals", column: "amount", app: "income" },
};
const samples = { income: { value: 9700 }, record: { id: "sample" } };
function bundle(slug: string, services: Manifest["services"] = {}, fake: object = samples) {
  const input = project(slug);
  const manifest = ManifestSchema.parse({ ...input.manifest, services: { ...input.manifest.services, ...services } });
  return { ...input, manifest, source: {
    ...input.source, "milk.yaml": encode(manifest), "schema.yaml": encode(database), "milk/fixtures.json": encode({ $apps: fake }),
  } };
}

const op = (revisionId: string, name: string, input: object = {}, idempotencyKey?: string) =>
  ({ revisionId, request: { id: "read", op: "apps.call", args: { name, input, idempotencyKey } } });
const target = (catalog: AppExchangeCatalog) => ({ id: catalog.project.id, ownerId: catalog.project.ownerId });
const sourcePath = "apps/orders/", targetPath = "apps/pilot/";
const job = targetPath + "jobs/morning";
const promote = (revision: string) => "revisions/" + revision + "/promote";
const rollback = (revision: string) => "revisions/" + revision + "/rollback";
const incoming = (catalog: AppExchangeCatalog, operation: string): AppImport => {
  const offer = catalog.offers.find(row => row.definition.operation === operation);
  assert.ok(offer);
  return offer.definition;
};

async function setup(t: TestContext) {
  const instance = await fixture(t);
  const { owner, invite } = instance;
  const source = owner.request;
  const builder = await invite("builder");
  const pilot = builder.request;
  const first = await source("deploy", "POST", bundle("orders", { exports: exportsByName }));
  const draft = await pilot("deploy", "POST", { ...bundle("pilot", { exports: { preview_total: metric } }), mode: "draft" });
  const provider = (): Promise<AppExchangeCatalog> => source(sourcePath + "exchanges");
  const consumer = (): Promise<AppExchangeCatalog> => pilot(targetPath + "exchanges");
  const pair = target(await consumer());
  const grant = (operation: string, extra: Partial<GrantExchange> = {}, expected = 200) =>
    source(sourcePath + "exchanges", "PUT", {
      revisionId: first.revisionId, version: 1, operation, target: pair, interactive: true, scheduled: false, ...extra,
    }, expected);
  const propose = (imports: Record<string, AppImport>, options: { version?: number; jobs?: Record<string, Job>; fake?: object } = {}) =>
    pilot("deploy", "POST", { ...bundle("pilot", { imports, jobs: options.jobs }, options.fake), mode: "draft", version: options.version ?? 0 });
  const review = (id: string): Promise<RevisionReview> => pilot(targetPath + "review/" + id);
  const orders = async () => (await source(sourcePath + "data/orders")).rows;
  const history = async () => (await pilot(targetPath + "data/totals")).rows;
  return { ...instance, source, pilot, first, builder, draft, provider, consumer, grant, propose, review, orders, history, pair };
}

test("two project owners approve a metric and a command, previews stay isolated and a retry inserts once", async t => {
  const { source, pilot, invite, draft, first, provider, consumer, grant, propose, review, orders, pair, app, pool, jobContext } = await setup(t);
  const reader = await invite("reader");
  const editor = await invite("editor");
  await source(sourcePath + "members/" + editor.id, "PUT", { role: "editor" });
  const initial = await provider();
  assert.deepEqual(initial.projects, []);
  assert.deepEqual(initial.exports, exportsByName);
  assert.equal((await consumer()).version, 0);
  assert.deepEqual((await consumer()).exports, {});
  assert.deepEqual((await review(draft.revisionId)).exports, { preview_total: metric });
  const pending = { revisionId: draft.revisionId, operation: "preview_total", target: target(initial),
    interactive: true, scheduled: false };
  await pilot(targetPath + "exchanges", "PUT", { ...pending, version: 0 }, 400);
  await pilot(targetPath + "exchanges", "PUT", { ...pending, version: 1 }, 409);
  assert.deepEqual((await provider()).offers, []);
  await source(targetPath + "exchanges", "GET", undefined, 404);
  await pilot(sourcePath + "exchanges", "GET", undefined, 404);
  const change = { revisionId: first.revisionId, version: 1, operation: "revenue", target: pair, interactive: true, scheduled: false };
  await editor.request(sourcePath + "exchanges", "PUT", change, 403);
  await grant("revenue", { target: target(initial) }, 400);
  await grant("revenue", { target: { ...pair, ownerId: reader.id } }, 409);
  await grant("revenue", { revisionId: draft.revisionId }, 409);
  await grant("missing", {}, 409);
  await grant("add_order", { scheduled: true }, 400);
  await grant("revenue", { scheduled: true });
  await grant("revenue", {}, 409);
  await grant("add_order");
  assert.deepEqual((await editor.request(sourcePath + "exchanges")).grants, []);
  const catalog = await consumer();
  assert.equal(catalog.offers.length, 2);
  assert.doesNotMatch(JSON.stringify(catalog.offers), /"where"|"detail"|"table"/);
  const income = incoming(catalog, "revenue");
  const record = incoming(catalog, "add_order");
  assert.equal(record.type, "insert");
  assert.deepEqual(record.fields, { net: "number", paid: "boolean", label: "text" });
  const imports = { income, record };
  const proposal = await propose(imports);
  const revision = proposal.revisionId;
  const summary = await review(revision);
  assert.equal(summary.canPublish, true);
  assert.deepEqual(summary.exchanges?.map(x => [x.status, x.fixture]), [["ready", "ready"], ["ready", "ready"]]);
  const asOwner = (name: string, data?: object, key?: string) =>
    pilot(targetPath + "runtime", "POST", op(revision, name, data, key));
  const order = { net: 4300, paid: true, label: "Bureau" };
  assert.deepEqual((await asOwner("income")).data, { value: 9700, simulated: true });
  assert.deepEqual((await asOwner("record", order, "invoice/1")).data, { id: "sample", simulated: true });
  assert.equal((await asOwner("record", order)).error.code, "APP_INPUT");
  assert.equal((await asOwner("record", { ...order, paid: 1 }, "invoice/1")).error.code, "APP_INPUT");
  assert.deepEqual(await orders(), []);
  assert.deepEqual((await provider()).events, []);
  const broken = await propose(imports, { fake: { income: { value: "unknown" } } });
  assert.deepEqual((await review(broken.revisionId)).exchanges?.map(x => x.fixture), ["invalid", "missing"]);
  assert.equal((await pilot(targetPath + "runtime", "POST", op(broken.revisionId, "income"))).error.code, "APP_FIXTURE_INVALID");
  assert.equal((await pilot(targetPath + "runtime", "POST", op(broken.revisionId, "record", order, "send"))).error.code, "APP_FIXTURE_MISSING");

  await pilot(promote(revision), "POST", { version: 0 });
  await pilot(targetPath + "members/" + reader.id, "PUT", { role: "viewer" });
  await reader.request(targetPath + "exchanges", "GET", undefined, 403);
  const asReader = (name: string, data?: object, key?: string) =>
    reader.request(targetPath + "runtime", "POST", op(revision, name, data, key));
  await reader.request(sourcePath + "runtime", "POST", op(first.revisionId, "income"), 404);
  assert.deepEqual((await asReader("income")).data, { value: 0, simulated: false });
  assert.equal((await asReader("income", { column: "label" })).error.code, "APP_INPUT");
  assert.equal((await asReader("record", { ...order, detail: "private" }, "invoice/1")).error.code, "APP_INPUT");
  assert.equal((await asReader("undeclared")).error.code, "UNDECLARED_SERVICE");
  const writes = await Promise.all([asReader("record", order, "invoice/1"), asReader("record", {
    label: "Bureau", paid: true, net: 4300,
  }, "invoice/1")]);
  assert.match(writes[0].data.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(writes[0].data, writes[1].data);
  assert.equal(writes[0].data.simulated, false);
  assert.equal((await asReader("record", { ...order, net: 77 }, "invoice/1")).error.code, "APP_IDEMPOTENCY_CONFLICT");
  const rows = await orders();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user_id, "app/" + pair.id);
  assert.equal(rows[0].detail, null);
  assert.ok((await asReader("record", { ...order, net: 23, paid: false }, "invoice/2")).ok);
  assert.deepEqual((await asReader("income")).data, { value: 4300, simulated: false });
  const { events } = await provider();
  assert.ok(events.some(e => e.status === "replayed"));
  assert.ok(events.some(e => e.status === "failed"));
  assert.ok(events.every(e => e.direction === "in" && e.peer === "pilot"));
  assert.ok((await consumer()).events.every(e => e.direction === "out" && e.peer === "orders"));
  assert.doesNotMatch(JSON.stringify(events), /Bureau|4300|invoice/);
  const cursor = async () => (await pool.query("select cursor from milk.table_changes order by topic")).rows;
  const before = await cursor();
  assert.ok(before.length > 0);
  for (let count = events.filter(e => e.operation === "add_order").length; count < 30; count++) {
    assert.equal((await asReader("record", order, "invoice/1")).data.id, writes[0].data.id);
  }
  assert.equal((await asReader("record", order, "invoice/3")).error.code, "APP_RATE_LIMIT");
  assert.equal((await asReader("income")).data.value, 4300);
  assert.equal((await asOwner("record", order, "invoice/1")).data.id, writes[0].data.id);
  assert.deepEqual(await cursor(), before, "replays never emit another change");
  await pool.query("update milk.exchange_events set created_at=now()-interval '25 hours' where operation='add_order'");
  assert.equal((await asReader("record", order, "invoice/1")).data.id, writes[0].data.id);
  assert.equal((await provider()).events.filter(e => e.operation === "add_order").length, 1);
  assert.equal((await orders()).length, 2);
  const scope = { appId: pair.id, actorId: reader.id, revisionId: revision, environment: "production" } as const;
  const read = { name: "income", input: {} };
  const manifest = bundle("pilot", { imports }).manifest;
  assert.deepEqual(await callApp({ ...jobContext, simulation: true }, scope, manifest, read), { value: 9700, simulated: true });
  await assert.rejects(callApp(jobContext, { ...scope, guestSession: random() }, manifest, read), { code: "FORBIDDEN" });

  const { token } = await pilot("tokens", "POST", { name: "Agent" });
  const agent = await app.request("https://milk.example/api/apps/pilot/runtime", {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(op(revision, "income")),
  });
  assert.equal(agent.status, 403);
  await pilot(targetPath + "members/" + reader.id, "DELETE", {});
  await reader.request(targetPath + "runtime", "POST", op(revision, "income"), 404);
  await assert.rejects(callApp(jobContext, scope, manifest, read), { code: "FORBIDDEN" });
});

test("a scheduled grant feeds a private report once per tick, pauses on revocation and cannot be rebound implicitly", async t => {
  const { source, pilot, first, consumer, provider, grant, propose, review, history, pool } = await setup(t);
  const seed = await source(sourcePath + "runtime", "POST", {
    revisionId: first.revisionId, request: { id: "seed", op: "db.query", args: {
      table: "orders", action: "insert", values: { label: "Abonnement", net: 871, paid: true },
    } },
  });
  assert.equal(seed.ok, true);
  await grant("revenue", { interactive: false, scheduled: true });
  const income = incoming(await consumer(), "revenue");
  const jobs = { morning: daily };
  const proposal = await propose({ income }, { jobs });
  const revision = proposal.revisionId;
  assert.equal((await review(revision)).jobs[0].status, "start");
  const tests = targetPath + "job-tests/" + revision;
  const [check] = (await pilot(tests)).tests;
  assert.equal(check.status, "untested");
  const tested = await pilot(tests + "/morning", "POST", { version: 0, stamp: check.stamp, confirm: true });
  assert.equal(tested.test.status, "passed");
  assert.deepEqual(tested.sample, [{ name: "amount", value: 871 }]);
  assert.equal((await pilot(targetPath + "jobs")).runs.length, 0);
  await pilot(promote(revision), "POST", { version: 0 });
  assert.equal((await pilot(targetPath + "runtime", "POST", op(revision, "income"))).error.code, "APP_MODE");
  const manual = (version: number) => pilot(job + "/run", "POST", { version });
  const enable = (version: number, status = 200) => pilot(job, "PATCH", { enabled: true, version }, status);
  const state = async () => (await pilot(targetPath + "jobs")).jobs[0];
  const due = () => pool.query("update milk.jobs set next_run=now()-interval '1 second' where enabled");
  assert.equal((await state()).enabled, false);
  assert.equal((await manual(1)).rows, 1);
  assert.equal((await history())[0].amount, 871);
  assert.equal((await history())[0].user_id, "job/morning");
  await enable(1);
  await due();
  assert.equal(await runDue(pool, undefined, true), undefined, "a local simulation never queries another app");
  const ticks = await Promise.all([runDue(pool), runDue(pool), runDue(pool)]);
  assert.equal(ticks.filter(Boolean).length, 1);
  assert.equal((await history()).length, 2);
  const { grants, events } = await provider();
  assert.deepEqual(events.map(e => e.mode), ["scheduled", "scheduled", "scheduled"]);
  const same = await propose({ income }, { version: 1, jobs });
  assert.equal((await review(same.revisionId)).jobs[0].status, "active");
  const before = (await state()).nextRun;
  await pilot(promote(same.revisionId), "POST", { version: 1 });
  assert.equal((await state()).nextRun, before);

  await grant("revenue", { revision: grants[0].revision, interactive: false });
  assert.equal((await state()).enabled, false);
  assert.equal((await state()).nextRun, null);
  assert.equal((await manual(2)).error, "JOB_ACCESS");
  assert.equal((await enable(2, 409)).error.code, "APP_NOT_CONNECTED");
  assert.deepEqual((await consumer()).offers, []);
  assert.equal((await review(same.revisionId)).exchanges?.[0].status, "missing");
  await grant("revenue", { scheduled: true });
  const next = incoming(await consumer(), "revenue");
  assert.notEqual(next.contract, income.contract);
  assert.equal((await manual(2)).error, "JOB_ACCESS");
  assert.equal((await history()).length, 2);
  assert.equal((await pilot(rollback(revision), "POST", { version: 2 }, 409)).error.code, "APP_NOT_CONNECTED");
  const refresh = await propose({ income: next }, { version: 2, jobs });
  assert.equal((await review(refresh.revisionId)).jobs[0].status, "restart");
  await pilot(promote(refresh.revisionId), "POST", { version: 2 });
  assert.equal((await state()).enabled, false);
  assert.equal((await manual(3)).rows, 1);
  assert.equal((await history()).length, 3);

  // The provider can take away just the interactive scope. The previous grant
  // revision can no longer be used to overwrite that decision.
  const { revision: prior } = (await provider()).grants[0];
  await enable(3);
  await grant("revenue", { revision: prior, interactive: false, scheduled: true });
  await grant("revenue", { revision: prior }, 409);
  assert.equal((await state()).enabled, true);
  assert.equal((await manual(3)).rows, 1);
  assert.equal((await pilot(targetPath + "runtime", "POST", op(refresh.revisionId, "income"))).error.code, "APP_MODE");
  const stale = await propose({ income: next }, { version: 3, jobs });
  const report = await review(stale.revisionId);
  assert.equal(report.canPublish, false);
  assert.equal(report.exchanges?.[0].status, "changed");
  assert.equal((await pilot(promote(stale.revisionId), "POST", { version: 3 }, 409)).error.code, "APP_CONTRACT_CHANGED");
  await source("deploy", "POST", { ...bundle("orders"), mode: "publish", version: 1 });
  assert.equal((await state()).enabled, false, "retiring a producer's metric immediately pauses the subscriber");
  assert.equal((await state()).nextRun, null);
  assert.equal((await manual(3)).error, "JOB_ACCESS");
  assert.equal((await history()).length, 4);
});

test("an export is pinned to its recipe, not to the app slug or the current release", async t => {
  const { source, pilot, first, consumer, provider, grant, propose, review, orders, pool } = await setup(t);
  await grant("revenue");
  await grant("add_order");
  const offers = await consumer();
  const income = incoming(offers, "revenue");
  const record = incoming(offers, "add_order");
  const imports = { income, record };
  const draft = await propose(imports);
  await pilot(promote(draft.revisionId), "POST", { version: 0 });
  const call = (name = "income", values?: object, key?: string) =>
    pilot(targetPath + "runtime", "POST", op(draft.revisionId, name, values, key));
  const order = { net: 8290, paid: true, label: "Pro" };
  const receipt = (await call("record", order, "invoice/3")).data;
  assert.equal((await call()).data.value, 8290);
  const old = await propose(imports, { version: 1 });
  const changed: Record<string, AppExport> = {
    revenue: { ...metric, where: { paid: false } },
    add_order: { ...command, fields: ["paid", "label", "net"] },
  };
  const request = { ...bundle("orders", { exports: changed }), version: 1 };
  const pending = await source("deploy", "POST", { ...request, mode: "draft" });
  assert.deepEqual((await source(sourcePath + "review/" + pending.revisionId)).exports, changed);
  assert.deepEqual((await provider()).exports, exportsByName);
  assert.equal((await call()).data.value, 8290);
  assert.ok(pending.changes.includes("~ export revenue grants revoked"));
  assert.ok(!pending.changes.some((entry: string) => entry.includes("add_order")));
  await source(promote(pending.revisionId), "POST", { version: 1 });
  assert.equal((await call()).error.code, "APP_NOT_CONNECTED");
  assert.deepEqual((await call("record", order, "invoice/3")).data, receipt);
  assert.equal((await orders()).length, 1);
  assert.deepEqual((await provider()).grants.map(g => g.definition.operation), ["add_order"]);
  assert.equal((await review(old.revisionId)).canPublish, false);
  assert.equal((await pilot(promote(old.revisionId), "POST", { version: 1 }, 409)).error.code, "APP_NOT_CONNECTED");
  const stale = await pilot("deploy", "POST", { ...bundle("pilot", { imports }), version: 1, mode: "publish" }, 409);
  assert.equal(stale.error.code, "APP_NOT_CONNECTED");

  // A rollback, even to the exact old recipe, cannot restore an invalidated grant.
  await source(rollback(first.revisionId), "POST", { version: 2 });
  assert.deepEqual((await provider()).grants.map(g => g.definition.operation), ["add_order"]);
  await grant("revenue", {}, 409);
  await grant("revenue", { version: 3 });
  assert.notEqual(incoming(await consumer(), "revenue").contract, income.contract);
  assert.equal((await call()).error.code, "APP_NOT_CONNECTED");
  assert.equal((await pool.query("select count(*)::int as n from milk.exchange_receipts")).rows[0].n, 1);
  await source("deploy", "POST", { ...bundle("orders"), mode: "publish", version: 3 });
  assert.deepEqual((await provider()).grants, []);
  assert.equal((await call("record", order, "invoice/3")).error.code, "APP_NOT_CONNECTED");
  assert.equal((await pool.query("select count(*)::int as n from milk.exchange_receipts")).rows[0].n, 0);
  assert.equal((await orders()).length, 1);
  assert.deepEqual((await consumer()).offers, []);
});

test("both projects must remain in the same organization with active owners, and transfers withdraw both directions", async t => {
  const { source, pilot, consumer, provider, grant, propose, pair, invite, builder } = await setup(t);
  const next = await invite("successor");
  await source("organizations", "POST", { name: "Autre équipe" });
  await source("deploy", "POST", bundle("elsewhere"));
  const other = await source("apps/elsewhere/exchanges");
  await source("organizations/default/switch", "POST", {});
  await grant("revenue", { target: target(other) }, 404);
  assert.deepEqual((await provider()).projects, []);
  await grant("revenue");
  const income = incoming(await consumer(), "revenue");
  const draft = await propose({ income });
  await pilot(promote(draft.revisionId), "POST", { version: 0 });
  const initial = await pilot(targetPath + "runtime", "POST", op(draft.revisionId, "income"));
  assert.equal(initial.data.value, 0);
  await pilot(targetPath + "transfer", "POST", { userId: next.id });
  assert.deepEqual((await provider()).grants, []);
  assert.deepEqual((await consumer()).offers, []);
  assert.equal((await next.request(targetPath + "runtime", "POST", op(draft.revisionId, "income"))).error.code, "APP_NOT_CONNECTED");
  await grant("revenue", { target: pair }, 409);
  const updated = target(await next.request(targetPath + "exchanges"));
  assert.equal(updated.id, pair.id);
  assert.equal(updated.ownerId, next.id);
  await grant("revenue", { target: updated });
  assert.notEqual(incoming(await consumer(), "revenue").contract, income.contract);
  await source(sourcePath + "transfer", "POST", { userId: builder.id });
  assert.deepEqual((await consumer()).offers, []);
  const after = await next.request(targetPath + "exchanges");
  assert.equal(after.events.length, 1);
  assert.doesNotMatch(JSON.stringify(after.events), /ownerId|[0-9a-f]{8}-/);
  const request = { revisionId: (await provider()).revisionId, version: 1, operation: "revenue", target: updated,
    interactive: true, scheduled: false };
  await pilot(sourcePath + "exchanges", "PUT", request);
  assert.equal((await consumer()).offers.length, 1);
  await next.request("apps/pilot", "DELETE", { confirm: "pilot" });
  const current = await pilot(sourcePath + "exchanges");
  assert.deepEqual(current.grants, []);
  assert.deepEqual(current.events, []);
  await next.request("deploy", "POST", bundle("pilot"));
  const recreated = await next.request(targetPath + "exchanges");
  assert.notEqual(recreated.project.id, updated.id);
  assert.deepEqual(recreated.offers, []);
  await pilot(sourcePath + "exchanges", "PUT", request, 404);
  await pilot(sourcePath + "exchanges", "PUT", { ...request, target: target(recreated), scheduled: true });
  const granted = incoming(await next.request(targetPath + "exchanges"), "revenue");
  const release = await next.request("deploy", "POST", {
    ...bundle("pilot", { imports: { income: granted }, jobs: { morning: daily } }), version: 1, mode: "publish",
  });
  const read = () => next.request(targetPath + "runtime", "POST", op(release.revisionId, "income"));
  assert.equal((await read()).data.value, 0);
  await next.request(job, "PATCH", { enabled: true, version: 2 });
  await source("members/" + builder.id, "PATCH", { disabled: true });
  assert.deepEqual((await next.request(targetPath + "exchanges")).offers, []);
  assert.equal((await read()).error.code, "APP_NOT_CONNECTED");
  assert.equal((await next.request(job + "/run", "POST", { version: 2 })).error, "JOB_ACCESS");
  assert.equal((await next.request(targetPath + "jobs")).jobs[0].enabled, false);
  assert.deepEqual((await next.request(targetPath + "data/totals")).rows, []);
});

test("recipes, local aliases, examples and calls have a single strict vocabulary", () => {
  const identity = { source: "source", operation: "revenue", contract: "fd97bc19-8cf5-44bc-9b76-719b0566ee3f" };
  const income: AppImport = { ...identity, type: "metric", interactive: true, scheduled: true };
  const record: AppImport = { ...identity, type: "insert", fields: { label: "text" }, interactive: true, scheduled: false };
  for (const invalid of [
    { ...command, fields: [] }, { ...command, fields: ["id"] }, { ...command, fields: ["label", "label"] },
    { ...command, fields: ["user_id"] }, { ...metric, where: {} }, { ...metric, limit: 1 },
  ]) assert.equal(AppExportSchema.safeParse(invalid).success, false);
  assert.equal(exportIssue(metric, database), undefined);
  assert.equal(exportIssue({ type: "metric", aggregate: "count", table: "totals" }, database), undefined);
  assert.ok(exportIssue(metric));
  const invalidOperations: AppExport[] = [
    { ...command, table: "notes" }, { ...command, fields: ["detail"] }, { ...command, table: "totals", fields: ["amount"] },
    { ...metric, where: { paid: "true" } }, { ...metric, where: { detail: null } }, { ...metric, aggregate: "count" },
    { ...metric, column: "label" }, { type: "metric", aggregate: "count", table: "notes" },
  ];
  for (const invalid of invalidOperations) assert.ok(exportIssue(invalid, database));
  for (const invalid of [
    { ...income, contract: "" }, { ...income, scheduled: false, interactive: false }, { ...record, scheduled: true },
    { ...record, fields: {} }, { ...income, table: "orders" },
  ]) assert.equal(AppImportSchema.safeParse(invalid).success, false);
  assert.equal(AppCallSchema.safeParse({ name: "income", input: { label: "x".repeat(32768) } }).success, false);
  assert.equal(AppCallSchema.safeParse({ name: "record", input: {}, idempotencyKey: "bad key" }).success, false);
  assert.equal(appInputIssue(record, { label: "A" }, "invoice/1"), undefined);
  assert.ok(appInputIssue(record, {}, "invoice/1"));
  assert.ok(appInputIssue(record, { label: "x".repeat(4097) }, "invoice/1"));
  assert.ok(appInputIssue(record, { label: "A" }));
  assert.ok(appInputIssue({ ...record, fields: { net: "number" } }, { net: Infinity }, "invoice/1"));
  assert.ok(appInputIssue(income, {}, "invoice/1"));
  assert.equal(appFixture(income, { value: 10, simulated: false }), undefined);
  assert.equal(appFixture(record, { value: 10 }), undefined);
  assert.deepEqual(appFixture(record, { id: "fake" }), { id: "fake", simulated: true });
  assert.equal(appJobIssue(daily, { income }), undefined);
  assert.ok(appJobIssue(daily));
  assert.ok(appJobIssue(daily, { income: record }));
  assert.ok(appJobIssue(daily, { income: { ...income, scheduled: false } }));
});

test("shared operations use the normal checks on direct publication and draft approval", async t => {
  const { owner: { request } } = await fixture(t);
  const invalid = bundle("broken", { exports: {
    secret: { type: "metric", aggregate: "count", table: "notes" },
  }, jobs: { morning: daily } });
  assert.match((await request("deploy", "POST", invalid, 400)).error.message, /INVALID_EXPORT/);
  const draft = await request("deploy", "POST", { ...invalid, mode: "draft" });
  const result: RevisionReview = await request("apps/broken/review/" + draft.revisionId);
  assert.equal(result.canPublish, false);
  assert.equal(result.codeValid, false);
  assert.ok(result.diagnostics.some(issue => issue.code === "INVALID_EXPORT"));
  assert.ok(result.diagnostics.some(issue => issue.code === "INVALID_JOB"));
  await request(promote(draft.revisionId), "POST", { version: 0 }, 400);
  const clean = await request("deploy", "POST", { ...bundle("broken"), mode: "draft", version: 0 });
  const ordinary: RevisionReview = await request("apps/broken/review/" + clean.revisionId);
  assert.equal(ordinary.exchanges, undefined);
  assert.equal(ordinary.exports, undefined);
  assert.equal(ordinary.canPublish, true);
});

test("reciprocal reports can run manually or on the same tick without calling another job", async t => {
  const { source, pilot, provider, consumer, grant, pool, history } = await setup(t);
  const jobs = { morning: daily };
  await grant("revenue", { scheduled: true });
  const income = { ...incoming(await consumer(), "revenue"), interactive: false };
  const shared = await pilot("deploy", "POST", {
    ...bundle("pilot", { exports: { mirror: metric }, imports: { income }, jobs }), mode: "publish", version: 0,
  });
  assert.equal((await pilot(targetPath + "runtime", "POST", op(shared.revisionId, "income"))).error.code, "APP_MODE");
  await pilot(targetPath + "exchanges", "PUT", {
    revisionId: shared.revisionId, version: 1, operation: "mirror", target: target(await provider()),
    scheduled: true, interactive: false,
  });
  const mirror = incoming(await provider(), "mirror");
  await source("deploy", "POST", {
    ...bundle("orders", { exports: exportsByName, imports: { income: mirror }, jobs }), mode: "publish", version: 1,
  });
  const other = sourcePath + "jobs/morning";
  const manual = await Promise.all([
    source(other + "/run", "POST", { version: 2 }), pilot(job + "/run", "POST", { version: 1 }),
  ]);
  assert.deepEqual(manual.map(m => m.error), [null, null]);
  await source(other, "PATCH", { enabled: true, version: 2 });
  await pilot(job, "PATCH", { enabled: true, version: 1 });
  await pool.query("update milk.jobs set next_run=now()-interval '1 second' where enabled");
  const jobsDue = await Promise.all([runDue(pool), runDue(pool)]);
  // One worker can still own the next row while the other skips it.
  if (!jobsDue.every(Boolean)) jobsDue.push(await runDue(pool));
  assert.deepEqual(jobsDue.filter(Boolean).map(row => row?.rows), [1, 1]);
  assert.equal((await history()).length, 2);
  assert.equal((await source(sourcePath + "data/totals")).rows.length, 2);
  assert.equal((await provider()).events.length, 4);
  assert.equal((await consumer()).events.length, 4);
});
