import type { Context, Hono } from "hono";
import type { PoolClient } from "pg";
import { JobSchema, routes, type JobRun, type JobStatus, type Manifest } from "../../../../packages/core/src/index.js";
import { apiSource } from "../../../../packages/core/src/api-snapshot.js";
import { schedule } from "../../../../packages/core/src/schedules.js";
import { attemptLimit, body, param, requireBrowser } from "../auth/http.js";
import { contracts, recorded } from "../integrations/contracts.js";
import { MetadataStore } from "../base/index.js";
import { access, activeMembers, authorize, hidden, type Access } from "../publisher/catalog.js";
import { fail } from "../publisher/errors.js";
import type { PublisherDependencies } from "../publisher/index.js";
import { organization } from "../runtime/organization.js";
import type { ServiceContext } from "../services/common.js";
import { scriptExample } from "./example.js";
import { inspectJobs } from "./checks.js";
import { health } from "./health.js";
import { reserveTest, finishTest } from "./test-run.js";
import { begin, finish, history, type Task } from "./runner.js";

function connectedJob(task: Task) {
  const { action } = task.definition;
  return !!apiSource(action) || action.type === "stripe_balance" || action.type === "app_snapshot";
}

// Released clients validate response objects strictly. Opt into the additional
// metadata explicitly, including on the immediate manual execution receipt.
const diagnostics = (c: Context) => c.req.header("X-Milk-Job-Diagnostics") === "1";
function runFor(c: Context, run: JobRun) {
  if (diagnostics(c)) return run;
  const { detail, fault, excerpt, size, running, ...legacy } = run;
  return legacy;
}

export async function listJobs(client: PoolClient, app: Access) {
  const { rows } = await client.query<Task & { enabled: boolean }>(
    "select name,definition,enabled,next_run from milk.jobs where app_id=$1 order by name", [app.id]);
  let jobs: JobStatus[] = rows.map(row => ({ name: row.name, definition: JobSchema.parse(row.definition),
    enabled: row.enabled, nextRun: row.next_run?.toISOString() ?? null }));
  if (!app.version) {
    const { rows: [draft] } = await client.query<{ manifest: Manifest }>(
      "select manifest from milk.revisions where app_id=$1 and id=$2", [app.id, app.revision_id]);
    jobs = Object.entries(draft.manifest.services?.jobs ?? {}).map(([name, definition]) => ({
      name, definition, enabled: false, nextRun: null,
    }));
  }
  return { jobs, runs: await history(client, app.id) };
}

export function registerJobs(app: Hono, deps: Pick<PublisherDependencies, "pool" | "publicOrigin" | "requireActor">, ctx: ServiceContext) {
  const store = new MetadataStore(deps.pool);
  // Owner tokens opt in to an exact operation. Browser writes still require
  // a trusted Origin. Never grant a manual production run through this path.
  function ownerIntent(c: Context) {
    if (!c.req.header("Authorization") || c.req.header("Origin") !== undefined ||
        c.req.header("Cookie") !== undefined) return;
    return c.req.header("X-Milk-Job-Intent");
  }
  async function scoped<T>(c: Context, write: boolean, work: (client: PoolClient, app: Access) => Promise<T>,
    monitoring?: { version: number; expected: boolean }) {
    const intent = ownerIntent(c);
    const cli = c.req.method === "PATCH" ? ["enable", "enable-post", "disable"].includes(intent ?? "") :
      c.req.method === "PUT" ? intent === "track" || intent === "untrack" :
      !!c.req.param("revisionId") && intent === "test";
    if (write && !cli) requireBrowser(c, deps.publicOrigin);
    const { id } = await deps.requireActor(c);
    const org = organization(c);
    const slug = param(c, "slug");
    return store.transaction(async client => {
      if (!(await activeMembers(client, org, [id])).has(id)) fail(403, "FORBIDDEN", "Inactive member");
      // A manual snapshot uses the same lock as the worker. A reciprocal
      // snapshot may pin this app as its source while a release still waits.
      const app = await access(client, id, org, slug, write && "noKey");
      authorize(app.role, write ? "owner" : "editor");
      const result = await work(client, app);
      if (write) await client.query("insert into milk.audit(app_id,actor_id,action,details) values ($1,$2,$3,$4)",
        [app.id, id, c.req.method === "PUT" ? "job.monitor" : c.req.method === "PATCH" ? "job.toggle" : c.req.param("revisionId") ? "job.test" : "job.run",
          { job: param(c, "job"), revisionId: c.req.param("revisionId"), ...monitoring, ...(cli && { via: "cli", intent }) }]);
      return result;
    });
  }
  async function task(client: PoolClient, app: Access, version: number, name: string) {
    if (!app.version || app.version !== version) fail(409, "VERSION_CONFLICT", "Refresh before changing a job");
    const { rows: [job] } = await client.query<Task>(`select app_id,name,definition,next_run
      from milk.jobs where app_id=$1 and name=$2 for update`, [app.id, name]);
    if (!job) hidden();
    return { ...job, version };
  }
  app.get(routes.jobs.path, async c => {
    const includeHealth = c.req.header("X-Milk-Job-Health") === "1";
    const result = await scoped(c, false, async (db, app) => {
      const { jobs, runs } = await listJobs(db, app);
      return { jobs, runs: runs.map(run => runFor(c, run)),
        ...(includeHealth && app.version > 0 && { health: await health(db, app, jobs) }) };
    });
    return c.json(result);
  });
  const limitExamples = attemptLimit();
  app.post(routes.scriptExample.path, async c => {
    requireBrowser(c, deps.publicOrigin);
    const input = await body(c, routes.scriptExample.input);
    await scoped(c, false, async (_db, app) => limitExamples(app.id));
    return c.json(await scriptExample(input, diagnostics(c)));
  });
  app.get(routes.jobTests.path, async c => {
    const revision = param(c, "revisionId");
    const allowTest = c.req.header("Authorization") === undefined || ownerIntent(c) === "test";
    return c.json(await scoped(c, false, async (db, app) =>
      (await inspectJobs(db, app, revision, !!ctx.simulation, allowTest, diagnostics(c))).report));
  });
  app.post(routes.testJob.path, async c => {
    const input = await body(c, routes.testJob.input);
    const pending = await scoped(c, true, (db, app) =>
      reserveTest(db, app, param(c, "revisionId"), param(c, "job"), input, !!ctx.simulation));
    const result = await finishTest(ctx, pending, diagnostics(c));
    // CLI diagnostics contain no provider values or reusable dispatch state.
    if (ownerIntent(c)) {
      const { target, stamp, ...test } = result.test;
      return c.json({ test, sample: [] });
    }
    return c.json(result);
  });
  app.put(routes.monitorJob.path, async c => {
    const { version, expected } = await body(c, routes.monitorJob.input);
    const name = param(c, "job");
    return c.json(await scoped(c, true, async (client, app) => {
      const intent = ownerIntent(c);
      if (intent && intent !== (expected ? "track" : "untrack")) fail(403, "FORBIDDEN", "Confirm the source monitoring change.");
      const current = await task(client, app, version, name);
      if (current.definition.action.type === "update") fail(400, "INVALID_JOB", "Choose a task that appends a report.");
      await client.query("update milk.jobs set expected=$3 where app_id=$1 and name=$2", [app.id, name, expected]);
      return { ok: true };
    }, { version, expected }));
  });
  app.patch(routes.toggleJob.path, async c => {
    const { version, enabled } = await body(c, routes.toggleJob.input);
    const name = param(c, "job");
    return c.json(await scoped(c, true, async (client, app) => {
      const current = await task(client, app, version, name);
      if (enabled && ctx.simulation && connectedJob(current)) {
        fail(403, "LOCAL_ONLY", "Connected reads require a published installation.");
      }
      const request = apiSource(current.definition.action);
      const intent = ownerIntent(c);
      if (intent && (enabled === (intent === "disable") ||
          (enabled && request?.method === "POST" && intent !== "enable-post"))) {
        fail(403, "JOB_CONFIRM_POST", "Confirm scheduled POST operations explicitly.");
      }
      if (enabled && request) {
        const { api, method } = request;
        const contract = (await contracts(ctx, client, app.organization_id, app.id, [api], true)).get(api);
        const binding = (await recorded(client, app.id, app.revision_id)).get(api);
        if (!contract?.enabled || !contract.approved || !contract.signature.execution ||
            contract.signature.method !== method || binding !== contract.fingerprint) {
          fail(409, "API_NOT_CONNECTED", "Review scheduled access for " + api + " in /studio/" + app.slug + "#api.");
        }
      }
      if (enabled && current.definition.action.type === "app_snapshot") {
        const grant = await client.query(`select from milk.jobs j
          join milk.app_exchanges g on g.id=j.exchange_id and g.target_id=j.app_id
          join milk.apps s on s.id=g.source_id
          join milk.workspace_members w on w.organization_id=g.organization_id and w.user_id=s.owner_id
          where j.app_id=$1 and j.name=$2 and g.scheduled and not w.disabled for share of g,w`, [app.id, name]);
        if (!grant.rowCount) fail(409, "APP_NOT_CONNECTED", "Request access to this metric before enabling the job.");
      }
      const next = enabled ? schedule(current.definition).nextRun() : null;
      if (enabled && !next) fail(409, "INVALID_JOB", "No upcoming run");
      await client.query(`update milk.jobs set enabled=$3,next_run=$4,claim=null,claim_until=null,
        resumed_at=case when $3 then clock_timestamp() else resumed_at end where app_id=$1 and name=$2 and enabled<>$3`,
        [app.id, name, enabled, next]);
      return { ok: true };
    }));
  });
  app.post(routes.runJob.path, async c => {
    const { version } = await body(c, routes.runJob.input);
    const name = param(c, "job");
    const pending = await scoped(c, true, async (client, app) => {
      const current = await task(client, app, version, name);
      if (ctx.simulation && connectedJob(current)) {
        fail(403, "LOCAL_ONLY", "Connected reads require a published installation.");
      }
      return await begin(client, current, "manual", new Date());
    });
    const result = await finish(ctx, pending);
    if (!result) fail(409, "CONFIG_CHANGED", "Job changed while running. Review the current version.");
    return c.json(runFor(c, result));
  });
}
