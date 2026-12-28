import type { Context, Hono } from "hono";
import type { PoolClient } from "pg";
import { JobSchema, routes, type JobStatus, type Manifest } from "../../../../packages/core/src/index.js";
import { schedule } from "../../../../packages/core/src/schedules.js";
import { body, param, requireBrowser } from "../auth/http.js";
import { MetadataStore } from "../base/index.js";
import { access, activeMembers, authorize, hidden, type Access } from "../publisher/catalog.js";
import { fail } from "../publisher/errors.js";
import type { PublisherDependencies } from "../publisher/index.js";
import { organization } from "../runtime/organization.js";
import type { ServiceContext } from "../services/common.js";
import { begin, finish, history, type Task } from "./runner.js";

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
  async function scoped<T>(c: Context, write: boolean, work: (client: PoolClient, app: Access) => Promise<T>) {
    if (write) requireBrowser(c, deps.publicOrigin);
    const { id } = await deps.requireActor(c);
    const org = organization(c);
    const slug = param(c, "slug");
    return store.transaction(async client => {
      if (!(await activeMembers(client, org, [id])).has(id)) fail(403, "FORBIDDEN", "Inactive member");
      const app = await access(client, id, org, slug, write);
      authorize(app.role, write ? "owner" : "editor");
      const result = await work(client, app);
      if (write) await client.query("insert into milk.audit(app_id,actor_id,action,details) values ($1,$2,$3,$4)",
        [app.id, id, c.req.method === "PATCH" ? "job.toggle" : "job.run", { job: param(c, "job") }]);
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
  app.get(routes.jobs.path, async c => c.json(await scoped(c, false, listJobs)));
  app.patch(routes.toggleJob.path, async c => {
    const { version, enabled } = await body(c, routes.toggleJob.input);
    const name = param(c, "job");
    return c.json(await scoped(c, true, async (client, app) => {
      const current = await task(client, app, version, name);
      if (enabled && ctx.simulation && current.definition.action.type === "stripe_balance") {
        fail(403, "LOCAL_ONLY", "Background Stripe reads require a published installation.");
      }
      const next = enabled ? schedule(current.definition).nextRun() : null;
      if (enabled && !next) fail(409, "INVALID_JOB", "No upcoming run");
      await client.query("update milk.jobs set enabled=$3,next_run=$4,claim=null,claim_until=null where app_id=$1 and name=$2 and enabled<>$3",
        [app.id, name, enabled, next]);
      return { ok: true };
    }));
  });
  app.post(routes.runJob.path, async c => {
    const { version } = await body(c, routes.runJob.input);
    const name = param(c, "job");
    const pending = await scoped(c, true, async (client, app) => {
      const current = await task(client, app, version, name);
      if (ctx.simulation && current.definition.action.type === "stripe_balance") {
        fail(403, "LOCAL_ONLY", "Background Stripe reads require a published installation.");
      }
      return await begin(client, current, "manual", new Date());
    });
    const result = await finish(ctx, pending);
    if (!result) fail(409, "CONFIG_CHANGED", "Job changed while running. Review the current version.");
    return c.json(result);
  });
}
