import type { Job, JobFailure, Manifest } from "../../../../packages/core/src/index.js";
import { apiSource, responseIssue, snapshotInput } from "../../../../packages/core/src/api-snapshot.js";
import { MetadataStore } from "../base/index.js";
import { readBalance, scheduledApi, type TestLease } from "../integrations/runtime.js";
import type { Scope } from "../runtime/access.js";
import { problem, type ServiceContext } from "../services/common.js";
import { sourceRows } from "./database.js";
import { runScript } from "./script.js";

type Receipt = Awaited<ReturnType<typeof scheduledApi>>;
export type Reading = { value: Receipt } | JobFailure;

// Shared by the manual runner, cron and the owner's explicit test. Scripts
// only see a single resolved input. No app, credential or DB handle crosses
// the worker boundary. No database locks are held while interpreting code.
export async function readJob(ctx: ServiceContext, scope: Scope, manifest: Manifest, name: string, job: Job,
  date: Date, beforeSend: () => Promise<void>, lease?: Omit<TestLease, "api">): Promise<Receipt | undefined> {
  const { action } = job;
  if (action.type === "stripe_balance") {
    const { api, currency } = action;
    const { amount, recheck } = await readBalance(ctx, scope, manifest, api, currency, beforeSend, lease && { ...lease, api });
    return { result: amount, recheck };
  }
  const request = apiSource(action);
  let api: Receipt | undefined;
  if (request) {
    const call = snapshotInput(request, date, job.timezone);
    api = await scheduledApi(ctx, scope, manifest, call, beforeSend, lease && { ...lease, api: request.api });
  }
  if (action.type !== "script") return api;
  if (api) {
    const error = responseIssue(api.result);
    if (error) problem(502, error);
  }
  const rows = action.source?.type === "rows" ? await new MetadataStore(ctx.pool).transaction(client =>
    sourceRows(client, scope, name, job)) : [];
  const result = await runScript(action.code, date, job.timezone, api?.result, rows);
  return { result, recheck: api?.recheck ?? (async () => {}) };
}
