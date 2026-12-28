import type { WorkingApp } from "./Draft.js";
import { call, FailureResponse } from "./api.js";

export async function workingTables(app: WorkingApp, signal: AbortSignal) {
  if (app.database === "disabled") return {};
  if (app.review?.schema) return app.review.schema.tables;
  const result = await call("schema", { slug: app.slug }, {}, signal);
  if (result.version !== app.version || result.revisionId !== app.revisionId || !result.schema ||
      !app.tables.every(table => Object.hasOwn(result.schema!.tables, table))) throw new FailureResponse(409);
  return result.schema.tables;
}
