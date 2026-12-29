// Studio, the CLI and the server predict and validate the same dates.
// Croner never registers a timer, PostgreSQL owns the durable schedule.
import { Cron } from "croner";
import { hasArchiveCredential } from "./credential.js";
import type { DatabaseSchema, Job } from "./project.js";

export function schedule({ cron, timezone = "UTC" }: Pick<Job, "cron" | "timezone">) {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5 || !fields.every(part => part.split(",").every(item =>
    /^(?:\*|\d{1,2}(?:-\d{1,2})?)(?:\/[1-9]\d?)?$/.test(item)))) throw new Error("INVALID_CRON");
  if (!/^[A-Za-z][A-Za-z0-9_+./-]*$/.test(timezone)) throw new Error("INVALID_TIMEZONE");
  new Intl.DateTimeFormat("en", { timeZone: timezone });
  return new Cron(fields.join(" "), { timezone, mode: "5-part", paused: true });
}

type Conditions = Record<string, string | boolean | number | null>;
type Columns = DatabaseSchema["tables"][string]["columns"];
function compatible(columns: Columns, name: string, value: Conditions[string]) {
  const kind = columns[name];
  return Object.hasOwn(columns, name) &&
    (value === null || kind === "json" || (kind === "text" ? typeof value === "string" : typeof value === kind));
}

export function jobIssue(job: Job, database?: DatabaseSchema) {
  try {
    if (!schedule(job).nextRun()) return "No upcoming occurrence. Check the day and month.";
  } catch {
    return "Use five numeric cron fields and an IANA timezone, e.g. '0 8 * * 1-5' in Europe/Paris.";
  }
  const { action } = job;
  const shared = (name: string) => database && Object.hasOwn(database.tables, name) &&
    database.tables[name].visibility !== "personal" ? database.tables[name].columns : undefined;
  const conditions = (cols: Columns, where: Conditions) =>
    Object.entries(where).every(([key, value]) => compatible(cols, key, value));
  const columns = shared(action.table);
  if (!columns || !database) return "Choose a declared team or report table as the target.";
  const report = database.tables[action.table].visibility === "report";
  if (report && action.type === "update") return "Reports are append-only. Insert a new observation instead.";
  if (action.type === "app_snapshot") {
    if (!report || columns[action.column] !== "number") return "Choose a numeric column in a report table for the shared metric.";
    return;
  }
  if (action.type === "script") {
    if (!report) return "Choose a report table for the result of the script.";
    if (hasArchiveCredential("job.js", action.code)) return "Keep credentials in Milk secrets, never in the script.";
    const source = action.source;
    if (source?.type === "rows") {
      const input = shared(source.table);
      if (!input) return "Select a team or report table in this app for the script input.";
      for (const column of source.columns) {
        if (column !== "created_at" && !Object.hasOwn(input, column)) return "Unknown script input column " + column + ".";
      }
    }
    return;
  }
  if (action.type === "api_snapshot") {
    if (!report) return "Choose a report table for the API snapshot. Reports are read-only for app users.";
    for (const name of Object.keys(action.fields)) {
      if (!Object.hasOwn(columns, name)) return "Unknown report column " + name + ".";
    }
    return;
  }
  if (action.type === "stripe_balance") {
    if (!report) return "Select a new table with visibility: report to keep Stripe snapshots read-only and internal.";
    if (columns[action.amountColumn] !== "number" || columns[action.currencyColumn] !== "text") {
      return "Stripe snapshots require a number column for minor units and a text column for currency.";
    }
    return;
  }
  if (action.type === "update" && !conditions(columns, action.where)) return "Check the update filter names and types.";
  for (const [name, value] of Object.entries(action.values)) {
    if (!Object.hasOwn(columns, name)) return "Unknown target column " + name + ".";
    if (value === null || typeof value !== "object") {
      if (!compatible(columns, name, value)) return "Check the value type for " + name + ".";
    } else if ("clock" in value) {
      if (columns[name] !== "text") return "Clock values require a text column (" + name + ").";
    } else {
      const source = shared(value.from);
      if (source && !report && database.tables[value.from].visibility === "report") {
        return "Aggregate internal reports only into another report table.";
      }
      if (!source || columns[name] !== "number") return "Aggregate a team table into a number column (" + name + ").";
      if (value.aggregate === "count" ? value.column !== undefined : !value.column || source[value.column] !== "number") {
        return "Omit column for count and name a numeric source column for other aggregates.";
      }
      if (value.where && !conditions(source, value.where)) return "Check the aggregate filter on " + name + ".";
    }
  }
}
