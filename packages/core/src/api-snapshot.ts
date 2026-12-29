import { inputIssue } from "./actions.js";
import { hasArchiveCredential } from "./credential.js";
import { ApiCallSchema, type ActionSignature, type ApiCall } from "./integrations.js";
import type { ApiSnapshot, DatabaseSchema } from "./project.js";
import { isJson } from "./records.js";

type Json = ApiCall["input"][string];
type Columns = DatabaseSchema["tables"][string]["columns"];
export const timeNames = ["now", "hour_ago", "today", "yesterday", "week_ago", "month_start"] as const;

export function localDay(date: Date, zone = "UTC") {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

// Substitute string values only, never property names, headers or URLs.
// Calendar offsets use local dates even across daylight-saving changes.
export function snapshotInput(action: ApiSnapshot, date: Date, zone?: string): ApiCall {
  const today = localDay(date, zone);
  const daysBefore = (days: number) => new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10);
  const values: Record<typeof timeNames[number], string> = {
    now: date.toISOString(), hour_ago: new Date(date.getTime() - 3_600_000).toISOString(),
    today, yesterday: daysBefore(1), week_ago: daysBefore(7), month_start: today.slice(0, 8) + "01",
  };
  function expand(value: Json, depth: number): Json {
    if (depth > 32) throw new Error("JOB_INPUT");
    if (typeof value === "string") return value.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_, name: string) => {
      if (!Object.hasOwn(values, name)) throw new Error("JOB_INPUT");
      return values[name as keyof typeof values];
    });
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(child => expand(child, depth + 1));
    return Object.fromEntries(Object.entries(value).map(([k, child]) => [k, expand(child, depth + 1)]));
  }
  return ApiCallSchema.parse({ name: action.api, method: action.method, input: expand(action.input ?? {}, 0) });
}

export function snapshotIssue(action: ApiSnapshot, known?: ActionSignature) {
  if (known && !known.execution) return "Enable scheduled access for " + action.api + " in Connections before using it in a job.";
  if (known && known.method !== action.method) return "The selected method must match " + known.method + " for " + action.api + ".";
  try {
    const { input } = snapshotInput(action, new Date("2025-01-01T00:00:00Z"));
    if (hasArchiveCredential("input.json", JSON.stringify(input))) return "Keep credentials in Milk secrets, never in the request.";
    if (known) return inputIssue(known, input);
  } catch {
    return "Check the job input, 32 KiB maximum. Date variables: " + timeNames.join(", ") + ".";
  }
}

function atPath(value: Json, path: string): Json | undefined {
  if (path === "$") return value;
  for (const part of path.split(".")) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, part)) return;
    if (Array.isArray(value)) {
      if (part === "length") value = value.length;
      else if (/^(0|[1-9]\d*)$/.test(part)) value = value[Number(part)];
      else return;
    } else value = value[part];
  }
  return value;
}

// A report either contains every selected value or no new row. In
// particular, partial GraphQL responses often arrive with HTTP 200.
export function snapshotValues(fields: ApiSnapshot["fields"], columns: Columns, response: Json) {
  if (response && typeof response === "object" && !Array.isArray(response) &&
      Array.isArray(response.errors) && response.errors.length) return;
  const values: Record<string, Json> = {};
  for (const [name, path] of Object.entries(fields)) {
    const value = atPath(response, path);
    if (!Object.hasOwn(columns, name) || value == null) return;
    const type = columns[name];
    if (type !== "json" && typeof value !== (type === "text" ? "string" : type)) return;
    values[name] = value;
  }
  // Also bounds repeated selections of the same (potentially large) subtree.
  if (isJson(values, 64 * 1024)) return values;
}
