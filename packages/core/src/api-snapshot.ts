import { inputIssue } from "./actions.js";
import { hasArchiveCredential } from "./credential.js";
import { ApiCallSchema, type ActionSignature, type ApiCall } from "./integrations.js";
import { reportByteLimit, type JobDiagnostic } from "./job-tests.js";
import type { ApiSnapshot, DatabaseSchema, Job } from "./project.js";
import { jsonByteLength } from "./records.js";

type Json = ApiCall["input"][string];
type Columns = DatabaseSchema["tables"][string]["columns"];
type Request = Pick<ApiSnapshot, "api" | "method" | "input">;
export function apiSource(action: Job["action"]) {
  if (action.type === "api_snapshot") return action;
  if (action.type === "script" && action.source?.type === "api") return action.source;
}
export const timeNames = ["now", "hour_ago", "today", "yesterday", "week_ago", "month_start", "week_start", "week_end"] as const;
type TimeName = typeof timeNames[number];
const maxOffset: Record<TimeName, number> = {
  now: 0, hour_ago: 0, yesterday: 0, week_ago: 0, today: 366, month_start: 24, week_start: 53, week_end: 53,
};

export function localDay(date: Date, zone = "UTC") {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

// Treat wall-clock fields as a UTC number only to measure the local offset.
// The formatter and cached boundaries live for a single request and timezone.
function dayBoundaries(zone = "UTC") {
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  const cache = new Map<number, string>();
  const day = 86_400_000;
  function wall(instant: number) {
    const parts: Record<string, number> = {};
    for (const { type, value } of clock.formatToParts(instant)) if (type !== "literal") parts[type] = Number(value);
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  }
  return (midnight: number, end: boolean) => {
    const target = midnight + (end ? day - 1000 : 0);
    const known = cache.get(target);
    if (known) return known;
    // Sample from the outside so a repeated time resolves to its first
    // occurrence for a start, or its last occurrence for an inclusive end.
    const outside = target + (end ? day : -day);
    const first = target - (wall(outside) - outside);
    const second = target - (wall(first) - first);
    let instant = second;
    if (first !== second && wall(second) !== target) {
      // The requested second is in a gap. The two offsets bracket the
      // transition. Locate the nearest actual second on the requested day.
      let low = Math.min(first, second), high = Math.max(first, second);
      while (high - low > 1000) {
        const mid = Math.floor((low + high) / 2000) * 1000;
        if (wall(mid) < target) low = mid;
        else high = mid;
      }
      instant = end ? low : high;
      const local = wall(instant);
      if (local < midnight || local >= midnight + day) throw new Error("JOB_INPUT");
    }
    const value = new Date(instant).toISOString().replace(".000Z", "Z");
    cache.set(target, value);
    return value;
  };
}

// The job's local day is a calendar date, not the instant the job ran.
// Use UTC calendar arithmetic on that day so DST never moves the boundary.
export function snapshotInput(action: Request, date: Date, zone?: string): ApiCall {
  const midnight = Date.parse(localDay(date, zone));
  let boundary: ReturnType<typeof dayBoundaries> | undefined;
  function resolve(_: string, name?: TimeName, offset?: string, format?: string) {
    const n = Number(offset ?? 0);
    if (!name || !Object.hasOwn(maxOffset, name) || Math.abs(n) > maxOffset[name]) throw new Error("JOB_INPUT");
    if (name === "now" || name === "hour_ago") {
      if (format) throw new Error("JOB_INPUT");
      return name === "now" ? date.toISOString() : new Date(date.getTime() - 3_600_000).toISOString();
    }
    const day = new Date(midnight);
    if (name === "month_start") {
      day.setUTCMonth(day.getUTCMonth() + n, 1);
    } else if (name === "week_start" || name === "week_end") {
      const sinceMonday = (day.getUTCDay() + 6) % 7;
      day.setUTCDate(day.getUTCDate() - sinceMonday + n * 7 + (name === "week_end" ? 6 : 0));
    } else {
      day.setUTCDate(day.getUTCDate() + (name === "yesterday" ? -1 : name === "week_ago" ? -7 : n));
    }
    if (format === "start" || format === "end") {
      boundary ??= dayBoundaries(zone);
      return boundary(day.getTime(), format === "end");
    }
    const label = day.toISOString().slice(0, 10);
    return format === "id" ? label.replaceAll("-", "_") : label;
  }
  // Only string values in the authorized input can change. Reject every
  // unmatched opening delimiter. Adjacent closing braces are valid GraphQL.
  const placeholder = /\{\{([a-z_]+)([+-][1-9]\d{0,2})?(?:\|(id|start|end))?\}\}|\{\{/g;
  function expand(value: Json, depth: number): Json {
    if (depth > 32) throw new Error("JOB_INPUT");
    if (typeof value === "string") return value.replace(placeholder, resolve);
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(child => expand(child, depth + 1));
    return Object.fromEntries(Object.entries(value).map(([k, child]) => [k, expand(child, depth + 1)]));
  }
  return ApiCallSchema.parse({ name: action.api, method: action.method, input: expand(action.input ?? {}, 0) });
}

export function snapshotIssue(action: Request, known?: ActionSignature) {
  if (known && !known.execution) return "Enable scheduled access for " + action.api + " in Connections before using it in a job.";
  if (known && known.method !== action.method) return "The selected method must match " + known.method + " for " + action.api + ".";
  try {
    const { input } = snapshotInput(action, new Date("2025-01-01T00:00:00Z"));
    if (hasArchiveCredential("input.json", JSON.stringify(input))) return "Keep credentials in Milk secrets, never in the request.";
    if (known) return inputIssue(known, input);
  } catch {
    return "Check the job input, 32 KiB maximum. Date variables: " + timeNames.join(", ") +
      ". Examples: {{today-6|start}}, {{week_end-1|end}}, {{week_start-1|id}}, {{month_start+1}}.";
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

// A partial response must not replace the last successful observation, even
// when the provider returned HTTP 200. Never echo provider messages or data.
export function responseIssue(response: Json) {
  if (!response || typeof response !== "object" || Array.isArray(response)) return;
  if (Array.isArray(response.errors) && response.errors.length) return "JOB_GRAPHQL";
  const { result } = response;
  if (response.jsonrpc === "2.0" && (response.error != null ||
      (result && typeof result === "object" && !Array.isArray(result) && result.isError === true))) return "JOB_RPC";
}

type Shape = NonNullable<JobDiagnostic["excerpt"]>[number];

function kind(value: Json | undefined): Shape["kind"] {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return typeof value === "string" ? "text" : "object";
}

function shape(path: string, value: Json | undefined): Shape {
  const count = Array.isArray(value) ? value.length :
    value && typeof value === "object" ? Object.keys(value).length : undefined;
  return { path, kind: kind(value), ...(count !== undefined && { count }) };
}

// Follow only the declared path. The first missing segment distinguishes an
// empty list from a field missing on an otherwise valid object.
function trace(value: Json, path: string) {
  const result = [shape("$", value)];
  if (path === "$") return result;
  let prefix = "";
  for (const part of path.split(".")) {
    prefix = prefix ? prefix + "." + part : part;
    const child = atPath(value, part);
    result.push(shape(prefix, child));
    if (child === undefined) break;
    value = child;
  }
  return result.slice(-6);
}

export type Projection = { values: Record<string, Json> } |
  (JobDiagnostic & { error: "JOB_SIZE" | "JOB_FIELDS" | "JOB_GRAPHQL" | "JOB_RPC" | "JOB_RETURN" });

function project(fields: [string, Json | undefined, string?][], columns: Columns): Projection {
  if (!fields.length || fields.length > 24) return { error: "JOB_RETURN" };
  const values: Record<string, Json> = {};
  for (const [name, value, path] of fields) {
    // A script may generate property names from private input. Only include
    // names already present in the declared schema in diagnostics.
    if (!Object.hasOwn(columns, name)) return { error: "JOB_RETURN" };
    const expected = columns[name];
    const actual = kind(value);
    if (value == null || (expected !== "json" && actual !== expected)) {
      return { error: "JOB_FIELDS", detail: { column: name, ...(path && { path }), expected, actual } };
    }
    values[name] = value;
  }
  // Also bounds repeated selections of the same (potentially large) subtree.
  const bytes = jsonByteLength(values);
  if (bytes === undefined) return { error: "JOB_RETURN" };
  if (bytes > reportByteLimit) return { error: "JOB_SIZE", size: { bytes, limit: reportByteLimit } };
  return { values };
}

export function inspectSnapshot(fields: ApiSnapshot["fields"], columns: Columns, response: Json): Projection {
  const error = responseIssue(response);
  if (error) return { error };
  const result = project(Object.entries(fields).map(([name, path]) => [name, atPath(response, path), path]), columns);
  if ("error" in result) {
    if (result.detail?.path) result.excerpt = trace(response, result.detail.path);
    if (result.size) result.excerpt = [...new Set(Object.values(fields))].slice(0, 6)
      .map(path => shape(path, atPath(response, path)));
  }
  return result;
}

export function inspectScript(columns: Columns, response: Json): Projection {
  if (!response || typeof response !== "object" || Array.isArray(response)) return { error: "JOB_RETURN" };
  return project(Object.entries(response), columns);
}

export function snapshotValues(fields: ApiSnapshot["fields"], columns: Columns, response: Json) {
  const result = inspectSnapshot(fields, columns, response);
  if ("values" in result) return result.values;
}
