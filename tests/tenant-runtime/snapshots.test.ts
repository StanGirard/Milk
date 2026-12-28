import assert from "node:assert/strict";
import { test } from "node:test";
import { ManifestSchema, type ApiCatalog, type JobRun } from "../../packages/core/src/index.js";
import { stripePreset } from "../../packages/core/src/integrations.js";
import { readBalance } from "../../apps/server/src/integrations/runtime.js";
import { runDue } from "../../apps/server/src/jobs/runner.js";
import { fixture, project, random } from "./fixture.js";

const encode = (input: unknown) => Buffer.from(JSON.stringify(input)).toString("base64");
const action = {
  type: "stripe_balance", api: "stripe_solde", currency: "eur", table: "history",
  amountColumn: "minor", currencyColumn: "currency",
};
const schema = { tables: {
  history: { visibility: "report", columns: { minor: "number", currency: "text" } },
  shared: { visibility: "team", columns: { minor: "number", currency: "text" } },
  personal: { visibility: "personal", columns: { minor: "number", currency: "text" } },
} };
function bundle(read = action, api: string[] = [read.api]) {
  const input = project("finance");
  const jobs = { morning: { cron: "0 8 * * *", timezone: "Europe/Paris", action: read } };
  const manifest = { ...input.manifest, services: { ...input.manifest.services, api, jobs } };
  return { ...input, manifest, source: { ...input.source, "milk.yaml": encode(manifest), "schema.yaml": encode(schema) } };
}
const path = "apps/finance/jobs";
const job = path + "/morning";

test("the scheduler snapshots the approved Stripe currency once per occurrence and keeps the last good value", async t => {
  let key = "rk_test_" + random();
  let called = 0;
  let beforeReply = async () => {};
  let data: unknown = { object: "balance", available: [{ amount: 5, currency: "usd" }, { amount: -372, currency: "eur" }] };
  const { pool, owner, jobContext, invite } = await fixture(t, {
    async externalApi(def, op, credential, input) {
      assert.equal(def.origin, stripePreset.origin);
      assert.equal(op.method, "GET");
      assert.equal(op.path, "/v1/balance");
      assert.ok(credential === key);
      assert.deepEqual(input, {});
      called++;
      await beforeReply();
      return data;
    },
  });
  const admin = owner.request;
  const { request: author } = await invite("finance");
  const proposal = (input: object) => author("deploy", "POST", { ...input, mode: "draft" });
  await admin("integrations", "POST", {
    label: "Finance", key, definition: { ...stripePreset, actions: [stripePreset.actions[0]] },
  });
  assert.equal(called, 1);
  for (const bad of [bundle(action, []), bundle({ ...action, table: "personal" }),
    bundle({ ...action, table: "shared" }), bundle({ ...action, api: "slack_alerte" }),
    bundle({ ...action, api: "stripe_virements" }),
    bundle({ ...action, amountColumn: "currency" }), bundle({ ...action, currencyColumn: "minor" })]) {
    const invalid = await author("deploy", "POST", bad, 400);
    assert.match(invalid.error.message, /INVALID_JOB/);
  }
  const draft = await proposal(bundle());
  const grant = async (allow: string[], slug = "finance") => {
    const { management }: ApiCatalog = await admin("integrations");
    assert.ok(management);
    const service = management.integrations[0];
    const app = management.apps.find(a => a.slug === slug)!;
    await admin("integrations/" + service.id + "/apps/" + slug, "PUT", { appId: app.id, revision: service.revision, allow });
  };
  await grant([action.api]);
  const promote = (revisionId: string, version: number) => author("revisions/" + revisionId + "/promote", "POST", { version });
  await promote(draft.revisionId, 0);
  assert.equal(called, 1);
  await admin(job + "/run", "POST", { version: 1 }, 404);
  const manual = (): Promise<JobRun> => author(job + "/run", "POST", { version: 1 });
  const first = await manual();
  assert.equal(first.error, null);
  assert.equal(first.rows, 1);
  const list = async () => (await author("apps/finance/data/history?limit=100")).rows
    .map((r: { minor: number; currency: string }) => [r.minor, r.currency]);
  assert.deepEqual(await list(), [[-372, "eur"]]);
  const query = (args: object) => author("apps/finance/runtime", "POST", {
    revisionId: draft.revisionId, request: { id: "history", op: "db.query", args: { table: "history", ...args } },
  });
  const selected = await query({ action: "select" });
  assert.equal(selected.data[0].user_id, "job/morning");
  const id = selected.data[0].id;
  const filters = [{ column: "id", value: id }];
  for (const operation of [
    { action: "insert", values: { minor: 2 } }, { action: "update", filters, values: { minor: 2 } },
    { action: "delete", filters }, { action: "increment", increment: { column: "minor", by: 1, id } },
  ]) {
    const response = await query(operation);
    assert.equal(response.ok, false, operation.action);
    assert.equal(response.error.code, "READ_ONLY_REPORT", operation.action);
  }
  assert.deepEqual((await query({ action: "aggregate", metrics: { count: "count" } })).data, [{ count: 1 }]);

  const enable = (enabled: boolean) => author(job, "PATCH", { enabled, version: 1 });
  const due = async (offset = 0) => {
    await pool.query("update milk.jobs set next_run=date_trunc('minute',now())-($1 * interval '1 minute')", [offset]);
  };
  const tick = () => runDue(pool, jobContext);
  await enable(true);
  await due();
  called = 0;
  assert.equal(await runDue(pool), undefined, "a local worker never starts an external read");
  const runs = await Promise.all([tick(), tick(), tick()]);
  assert.equal(runs.filter(Boolean).length, 1);
  assert.equal(called, 1);
  assert.deepEqual(await list(), [[-372, "eur"], [-372, "eur"]]);
  const next = (await author(path)).jobs[0].nextRun;
  data = { available: [{ amount: 0, currency: "gbp" }] };
  assert.equal((await manual()).error, "JOB_CURRENCY");
  data = { available: [{ amount: 2, currency: "eur" }, { amount: 3, currency: "eur" }] };
  assert.equal((await manual()).error, "JOB_CURRENCY");
  for (const amount of [1.01, "300", Number.MAX_SAFE_INTEGER + 1, null]) {
    data = { available: [{ amount, currency: "eur" }, { amount: 0, currency: "eur" }] };
    assert.equal((await manual()).error, "JOB_PROVIDER");
  }
  beforeReply = async () => { throw new Error("unavailable"); };
  assert.equal((await manual()).error, "JOB_PROVIDER");
  assert.equal((await author(path)).jobs[0].nextRun, next);
  assert.equal((await list()).length, 2);

  // The provider can be slow. The owner and administrator must still be able
  // to pause the job or withdraw the grant while it is in flight.
  data = { object: "balance", available: [{ amount: 0, currency: "eur" }] };
  beforeReply = async () => {
    const busy = await author(job + "/run", "POST", { version: 1 }, 409);
    assert.equal(busy.error.code, "JOB_BUSY");
    await grant([]);
  };
  assert.equal((await manual()).error, "JOB_ACCESS");
  const after = called;
  assert.equal((await manual()).error, "JOB_ACCESS");
  assert.equal(called, after);
  await grant([action.api]);
  await due(1);
  beforeReply = async () => { await enable(false); };
  await tick();
  assert.equal((await list()).length, 2);
  assert.equal((await author(path)).jobs[0].enabled, false);
  beforeReply = async () => {};
  assert.equal((await manual()).rows, 1);
  assert.deepEqual((await list())[0], [0, "eur"]);
  // Simulate a worker disappearing between its GET and commit. One other
  // worker takes over the expired lease. The late result must be discarded.
  await enable(true);
  await pool.query("update milk.jobs set next_run=clock_timestamp()-interval '2 seconds'");
  let takeover: JobRun | undefined;
  beforeReply = async () => {
    beforeReply = async () => {};
    await pool.query("update milk.jobs set claim_until=now()-interval '1 second'");
    takeover = await tick();
  };
  assert.equal(await tick(), undefined);
  assert.equal(takeover?.rows, 1);
  assert.equal((await list()).length, 4);

  // A concurrent publication, even one keeping the schedule, retires the
  // old worker and preserves the pending occurrence for the new version.
  const second = await proposal({ ...bundle(), version: 1 });
  await pool.query("update milk.jobs set next_run=clock_timestamp()-interval '1 second'");
  beforeReply = async () => { await promote(second.revisionId, 1); };
  assert.equal(await tick(), undefined);
  assert.equal((await list()).length, 4);
  beforeReply = async () => {};
  assert.equal((await tick())?.version, 2);
  assert.equal((await list()).length, 5);
  // The integration edit revision covers all projects. The receipt only
  // depends on this project's permission, service state and credential.
  await author("deploy", "POST", project("another"));
  beforeReply = async () => { await grant([action.api], "another"); };
  const again = (): Promise<JobRun> => author(job + "/run", "POST", { version: 2 });
  assert.equal((await again()).rows, 1, "an unrelated grant does not cancel the reading");
  const change = async (input: object) => {
    const { management }: ApiCatalog = await admin("integrations");
    const { id, revision } = management!.integrations[0];
    await admin("integrations/" + id, "PUT", { revision, ...input });
  };
  beforeReply = async () => {
    beforeReply = async () => {};
    key = "rk_test_" + random();
    await change({ key });
  };
  assert.equal((await again()).error, "JOB_ACCESS");
  beforeReply = async () => {
    await change({ enabled: false });
    await change({ enabled: true });
  };
  assert.equal((await again()).error, "JOB_ACCESS");
  assert.equal((await list()).length, 6);
  assert.ok(!JSON.stringify(await author(path)).includes(key));
});

test("a custom HTTP action with the same name and path cannot be used as a background Stripe source", async t => {
  let calls = 0;
  const { owner, jobContext, pool } = await fixture(t, { async externalApi() { calls++; return {}; } });
  const definition = { ...stripePreset, origin: "https://provider.example", actions: [stripePreset.actions[0]] };
  const admin = owner.request;
  await admin("integrations", "POST", { label: "Interne", key: random(), definition });
  const input = project("finance");
  const manifest = { ...input.manifest, services: { ...input.manifest.services, api: [action.api] } };
  const draft = await admin("deploy", "POST", { ...input, manifest, mode: "draft",
    source: { ...input.source, "milk.yaml": encode(manifest) } });
  const { management }: ApiCatalog = await admin("integrations");
  const service = management!.integrations[0];
  const appId = management!.apps[0].id;
  await admin("integrations/" + service.id + "/apps/finance", "PUT",
    { appId, revision: service.revision, allow: [action.api] });
  await admin("revisions/" + draft.revisionId + "/promote", "POST", { version: 0 });
  const { rows: [{ org }] } = await pool.query("select organization_id as org from milk.apps where id=$1", [appId]);
  const scope = { appId, actorId: owner.id, environment: "production" as const,
    organizationId: org, revisionId: draft.revisionId };
  await assert.rejects(readBalance(jobContext, scope, ManifestSchema.parse(manifest), action.api, "eur"), { code: "API_NOT_CONNECTED" });
  const result = await admin("apps/finance/runtime", "POST", { revisionId: draft.revisionId,
    request: { id: "send", op: "api.call", args: { name: action.api, input: {}, method: "SLACK" } } });
  assert.equal(result.error.code, "API_CONTRACT_CHANGED");
  assert.equal(calls, 0);
});
