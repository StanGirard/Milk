// Node only. Parse the files the player actually loads, never execute app code.
// The CLI and the server use the same rules, including for compiled frontends.
import { posix } from "node:path";
import { parse, type AnyNode, type CallExpression, type Node } from "acorn";
import { ancestor } from "acorn-walk";
import { Parser } from "htmlparser2";
import { measurementIssue, parseDocuments, parseGrid, parseMetric, parseTrend } from "./trends.js";
import type { DeployInput, Diagnostic } from "./api.js";
import { dynamic, inputIssue, standardAction } from "./actions.js";
import { sensitiveVariable, type ActionSignature } from "./integrations.js";
import { VariableNameSchema } from "./secrets.js";
import { importMap } from "./import-map.js";
import { moduleIndex } from "./modules.js";
import { appInputIssue, appJobIssue, exportIssue } from "./exchanges.js";
import { apiSource, snapshotIssue } from "./api-snapshot.js";
import { jobIssue } from "./schedules.js";
import { scriptIssue } from "./script.js";
import type { DatabaseSchema } from "./project.js";

type Location = { file: string; line: number };
type Execution = { order: number; timing: "sync" | "defer" | "async" };
type Script = Location & { type: "module" | "script"; inline?: string; execution?: Execution };
type Severity = Diagnostic["severity"];
const text = (value: string) => Buffer.from(value, "base64").toString("utf8");
const literal = (node?: AnyNode) => node?.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
function property(node: AnyNode) {
  if (node.type !== "MemberExpression") return;
  return !node.computed && node.property.type === "Identifier" ? node.property.name : literal(node.property);
}
function milk(node: AnyNode) {
  if (node.type === "Identifier") return node.name === "milk";
  return node.type === "MemberExpression" && property(node) === "milk" && node.object.type === "Identifier"
    && ["window", "globalThis"].includes(node.object.name);
}

function fields(node?: AnyNode): [string, AnyNode][] {
  if (node?.type !== "ObjectExpression") return [];
  return node.properties.flatMap(field => {
    if (field.type !== "Property" || field.computed) return [];
    const key = field.key.type === "Identifier" ? field.key.name : literal(field.key);
    return key ? [[key, field.value] as [string, AnyNode]] : [];
  });
}

// A later spread or computed property can replace a literal destination.
// Only block writes to reports when the final table is known.
function fixedField(node: AnyNode | undefined, key: string) {
  if (node?.type !== "ObjectExpression") return;
  for (let i = node.properties.length - 1; i >= 0; i--) {
    const field = node.properties[i];
    if (field.type !== "Property" || field.computed) return;
    if ((field.key.type === "Identifier" ? field.key.name : literal(field.key)) === key) return field.value;
  }
}

const tableMethods = ["select", "insert", "update", "delete", "aggregate", "increment", "subscribe", "describe"];
const queryMethods = ["select", "order", "eq", "range", "limit", "single", "maybeSingle", "then"];
function query(node: AnyNode) {
  const calls = [];
  let cursor = node;
  while (calls.length < 24 && cursor.type === "CallExpression" && cursor.callee.type === "MemberExpression") {
    const method = property(cursor.callee);
    if (!method) return;
    if (method === "from" && milk(cursor.callee.object)) {
      return { table: literal(cursor.arguments[0]), methods: calls.reverse() };
    }
    calls.push(method);
    cursor = cursor.callee.object;
  }
}

export function blockers(findings: Diagnostic[]) {
  return findings.filter(item => item.severity === "error")
    .slice(0, 5).map(({ file, line, code, message }) => file + ":" + line + " [" + code + "] " + message).join("\n");
}

export function analyze({ assets, manifest }: Pick<DeployInput, "assets" | "manifest">, schema?: DatabaseSchema,
  contracts?: readonly ActionSignature[], sourceModule?: { file: string; code: string }) {
  const frontend = sourceModule ? "" : manifest.frontend.replace(/\/$/, "") + "/";
  const signatures = contracts && new Map(contracts.map(contract => [contract.name, contract]));
  const errors: Diagnostic[] = [];
  const warnings: Diagnostic[] = [];
  const seen = new Set<string>();
  const queue: Script[] = [];
  const modules = moduleIndex();
  let budget = 3 * 1024 * 1024;
  let sdk = false;
  let usesSdk: Location | undefined;
  const imports = importMap();
  const sdkTags: Execution[] = [];
  const entry = { file: "index.html", line: 1 };
  function report(at: Location, code: string, message: string, severity: Severity = "warning") {
    const list = severity === "error" ? errors : warnings;
    if (list.length >= 32 || list.some(item => item.code === code && item.line === at.line &&
          item.file === frontend + at.file && item.message === message)) return;
    list.push({ code, message, severity, file: (frontend + at.file).slice(0, 300), line: at.line });
  }
  for (const [name, operation] of Object.entries(manifest.services?.exports ?? {})) {
    const issue = exportIssue(operation, schema);
    if (issue) errors.push({ file: "milk.yaml", line: 1, severity: "error", code: "INVALID_EXPORT", message: name + " · " + issue });
  }
  const reportSources = new Map<string, string[]>();
  for (const [name, job] of Object.entries(manifest.services?.jobs ?? {})) {
    let issue = jobIssue(job, schema) ?? appJobIssue(job, manifest.services?.imports);
    const { action } = job;
    if (action.type !== "update") {
      reportSources.set(action.table, [...reportSources.get(action.table) ?? [], name]);
    }
    if (!issue && action.type === "script") issue = scriptIssue(action.code);
    const request = apiSource(action);
    if (!issue && request) {
      const known = signatures?.get(request.api) ?? standardAction(request.api);
      if (!manifest.services?.api?.includes(request.api)) issue = "Declare " + request.api + " in services.api.";
      else issue = snapshotIssue(request, known);
    }
    if (!issue && action.type === "stripe_balance") {
      const known = signatures?.get(action.api) ?? standardAction(action.api);
      if (!manifest.services?.api?.includes(action.api)) issue = "Declare " + action.api + " in services.api.";
      else if (known && (known.method !== "GET" || known.response !== "balance")) {
        issue = "Select a Stripe balance read for " + action.api + ". For custom APIs use api_snapshot.";
      }
    }
    if (issue) errors.push({ file: "milk.yaml", line: 1, severity: "error", code: "INVALID_JOB", message: name + " · " + issue });
  }
  function asset(at: Location, value: string, type?: Script["type"], imported = false, execution?: Execution) {
    const mapped = imported ? imports.resolve(at.file, value) : undefined;
    const url = (mapped ?? value).trim().split(/[?#]/, 1)[0];
    if (url === "/sdk.js" && type) {
      sdk = true;
      if (execution) sdkTags.push(execution);
      return;
    }
    const severity = type ? "error" : "warning";
    if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(url)) {
      if (!type && /^(data:|blob:)/i.test(url)) return;
      report(at, "EXTERNAL_ASSET", "The player blocks external files. Bundle this resource with the app.", severity);
      return;
    }
    if (!url && !type) return;
    if (url.startsWith("/") || url.includes("\\")) {
      report(at, "ABSOLUTE_PATH", 'Use a relative URL. For Vite, set base: "./" and rebuild.', severity);
      return;
    }
    if (imported && !/^\.{1,2}\//.test(url)) {
      report(at, "BARE_IMPORT", "Bundle this package or import a relative file starting with ./ or ../.", severity);
      return;
    }
    let file;
    try {
      file = posix.join(mapped ? "." : posix.dirname(at.file), decodeURIComponent(url));
    } catch {
      report(at, "INVALID_URL", "Check the percent encoding in this path.", severity);
      return;
    }
    if (!Object.hasOwn(assets, file)) {
      report(at, "MISSING_ASSET", "Include " + JSON.stringify(file.slice(0, 160)) + " in the frontend or correct the path and its case.", severity);
      return;
    }
    if (!type) return;
    if (!/\.m?js$/i.test(file)) {
      if (!/\.json$/i.test(file) || !imported) report(at, "SCRIPT_TYPE", "Compile this script into a .js or .mjs file.", "error");
      return;
    }
    const id = type + ":" + file;
    if (!seen.has(id)) {
      seen.add(id);
      queue.push({ file, type, line: 1, execution });
    }
    return file;
  }

  function blockedForm(at: Location) {
    report(at, "BLOCKED_FORM", 'Use a button with type="button" and form.reportValidity() in its click handler. The player blocks form submission.');
  }
  function blockedNavigation(at: Location) {
    report(at, "BLOCKED_NAVIGATION", "Navigating away closes the player. Keep views on one page and use fragment links.");
  }
  const page = sourceModule ? "" : text(assets["index.html"]);
  let cursor = 0, line = 1, ignored = 0;
  let inline: { type: Script["type"] | "map"; offset: number; line: number; execution: Execution } | undefined;
  // Offsets always advance. A long document with many tags takes one pass.
  function lineAt(index: number) {
    for (; cursor < index; cursor++) if (page[cursor] === "\n") line++;
    return line;
  }
  const html = new Parser({
    onopentag(name, attrs) {
      if (name === "template" || name === "noscript") ignored++;
      if (ignored) return;
      const at = { file: entry.file, line: lineAt(html.startIndex) };
      if (name === "milk-trend" || name === "milk-metric") {
        usesSdk ??= at;
        const trend = name === "milk-trend";
        const code = trend ? "INVALID_TREND" : "INVALID_METRIC";
        const spec = trend ? parseTrend(attrs) : parseMetric(attrs);
        if (!spec) {
          report(at, code, measurementIssue(attrs) ?? (trend
            ? "Set table and numeric column on <milk-trend>. Choose 2–90 points or a daily period (7d, 30d, 90d) with latest, sum, avg, min or max."
            : "Choose operation latest, sum, avg, min, max or count (no column). For compare use latest or a 7d, 30d or 90d period."), "error");
        } else if (!schema || !Object.hasOwn(schema.tables, spec.table) ||
            (spec.column && schema.tables[spec.table].columns[spec.column] !== "number")) {
          report(at, code, "Check the declared table and numeric column for " + spec.table + (spec.column ? "." + spec.column : "") + ".", "error");
        } else if (spec.job && schema.tables[spec.table].visibility !== "report") {
          report(at, code, "Use job only with a report table.", "error");
        } else if (schema.tables[spec.table].visibility === "report") {
          // A dashboard can intentionally retain a retired source's history.
          const sources = reportSources.get(spec.table) ?? [];
          if (spec.job && !sources.includes(spec.job)) {
            report(at, "REPORT_SOURCE", "No current job named " + spec.job + " writes to " + spec.table +
              ". Check services.jobs or confirm you want historical readings only.");
          } else if (!spec.job && sources.length > 1) {
            report(at, "REPORT_SOURCE", "Several jobs write to " + spec.table +
              '. Set job="' + sources[0] + '" with the intended name to isolate one source.');
          }
        }
      } else if (name === "milk-documents") {
        usesSdk ??= at;
        const spec = parseDocuments(attrs);
        if (!spec || spec.visibility !== manifest.services?.storage?.visibility) {
          report(at, "INVALID_DOCUMENTS", "Declare services.storage.visibility as personal or team and match <milk-documents visibility> to it. Default is personal.", "error");
        }
      } else if (name === "milk-table") {
        usesSdk ??= at;
        const spec = parseGrid(attrs);
        if (!spec || !schema || !Object.hasOwn(schema.tables, spec.table)) {
          report(at, "INVALID_TABLE", "Use a declared table, a comma-separated list of 1–12 unique columns, optional labels separated by | and page-size 1–50.", "error");
        } else {
          const fields = schema.tables[spec.table].columns;
          const bad = [...spec.columns, ...spec.detail ?? []].find(k => !["id", "created_at"].includes(k) &&
            (!Object.hasOwn(fields, k) || fields[k] === "json"));
          if (bad) report(at, "INVALID_TABLE", "Choose a declared scalar column. Check " + spec.table + "." + bad + ".", "error");
        }
      }
      if (name === "form" && ("onsubmit" in attrs || attrs.action)) blockedForm(at);
      if (name === "a" && attrs.href && !attrs.href.startsWith("#")) {
        if ("download" in attrs) report(at, "BLOCKED_DOWNLOAD", "Downloads are blocked. Offer a text area for copying data.");
        else blockedNavigation(at);
      }
      if (name === "script") {
        const mime = attrs.type?.split(";")[0].trim().toLowerCase();
        const execution: Execution = {
          order: html.startIndex,
          timing: "async" in attrs && (attrs.src !== undefined || mime === "module") ? "async"
            : mime === "module" || (attrs.src !== undefined && "defer" in attrs) ? "defer" : "sync",
        };
        if (mime === "importmap") {
          inline = { type: "map", execution, offset: html.endIndex + 1, line: at.line };
          return;
        }
        if ("nomodule" in attrs || (mime && mime !== "module" && !/^(?:text|application)\/(?:java|ecma)script$/.test(mime))) return;
        const type = mime === "module" ? "module" : "script";
        if (attrs.src !== undefined) asset(at, attrs.src, type, false, execution);
        else inline = { type, execution, offset: html.endIndex + 1, line: lineAt(html.endIndex + 1) };
      } else if (name === "link" && /\bstylesheet\b/i.test(attrs.rel) && attrs.href) asset(at, attrs.href);
      else if (name === "img" && attrs.src) asset(at, attrs.src);
      else if (name === "input" && ["item", "length", "namedItem"].includes(attrs.name)) {
        report(at, "FIELD_NAME", "Use form.elements.namedItem(name) to read fields named item, length or namedItem.");
      }
    },
    onclosetag(name) {
      if (name === "template" || name === "noscript") ignored--;
      if (name !== "script" || !inline) return;
      const contents = page.slice(inline.offset, html.startIndex);
      if (inline.type === "map") {
        if (!imports.add(contents)) report({ file: entry.file, line: inline.line }, "INVALID_IMPORT_MAP",
          "Use a JSON import map with local file aliases, or bundle the modules.", "error");
      } else queue.push({ file: entry.file, type: inline.type, line: inline.line, inline: contents, execution: inline.execution });
      inline = undefined;
    },
  });
  if (sourceModule) {
    // Vite supplies resolved, transpiled modules before names are minified.
    // Resolve imports and verify SDK loading only on the finished asset tree.
    sdk = true;
    queue.push({ file: sourceModule.file, type: "module", line: 1, inline: sourceModule.code });
  } else html.end(page);

  function checkTable(at: Location, name: string | undefined, source: string) {
    if (name !== undefined && !Object.hasOwn(schema?.tables ?? {}, name)) {
      report(at, "UNKNOWN_TABLE", "Declare " + JSON.stringify(name.slice(0, 80)) + " in the database schema or correct " + source + ".");
    }
  }

  function inspectCall(call: CallExpression, at: Location) {
    const target = call.callee;
    if (target.type === "Identifier" && target.name === "fetch" && /^(?:https?:|\/)/i.test(literal(call.arguments[0]) ?? "")) {
      report(at, "BLOCKED_FETCH", "Use a Milk connection for an external API. The player can only fetch bundled files.");
    }
    if (target.type !== "MemberExpression") return;
    const method = property(target);
    if ((method === "addEventListener" && literal(call.arguments[0]) === "submit") ||
        method === "requestSubmit" || method === "submit") blockedForm(at);
    if (target.object.type === "Identifier") {
      const host = target.object.name;
      if ((host === "window" && method === "open") ||
          (host === "location" && ["reload", "assign", "replace"].includes(method ?? ""))) blockedNavigation(at);
      if (host === "window" && ["alert", "confirm", "prompt", "print"].includes(method ?? "")) {
        report(at, "BLOCKED_DIALOG", "Use an in-page dialog. Browser dialogs and printing are unavailable in the player.");
      }
    }
    const owner = target.object;
    if (owner.type === "MemberExpression" && owner.object.type === "MemberExpression" &&
        property(owner.object) === "connections" && milk(owner.object.object)) {
      const alias = property(owner);
      if (alias && method && !(Object.hasOwn(manifest.connections ?? {}, alias) && manifest.connections?.[alias].allow.includes(method))) {
        report(at, "UNDECLARED_TOOL", "Check the connection alias and include this tool in its allow list in milk.yaml.");
      }
    }
    if (target.object.type === "MemberExpression" && milk(target.object.object)) {
      const capability = property(target.object);
      const available = capability === "services" ? ["status"] : capability === "auth" ? ["getUser"] : capability === "email" ? ["send"]
        : capability === "env" ? ["get"] : capability === "api" || capability === "apps" ? ["call"]
        : capability === "storage" ? ["upload", "list", "download", "image", "remove"] : undefined;
      if (available) {
        usesSdk ??= at;
        if (method && !available.includes(method)) report(at, "SDK_METHOD", "Available methods on milk." + capability + ": " + available.join(", ") + ".");
      }
      const key = literal(call.arguments[0]);
      if (capability === "apps" && method === "call") {
        const [alias, input, options] = call.arguments;
        const links = manifest.services?.imports;
        const action = key && links && Object.hasOwn(links, key) ? links[key] : undefined;
        if (!action) {
          if (!alias || alias.type === "Literal" || !Object.keys(links ?? {}).length) {
            report(at, "UNDECLARED_APP", "Choose an offered operation with milk exchanges --json and declare its local alias in services.imports.", "error");
          }
        } else if (input?.type === "Literal" || input?.type === "ArrayExpression" ||
            options?.type === "Literal" || options?.type === "ArrayExpression" || call.arguments.length > 3) {
          report(at, "APP_INPUT", "Pass a fields object and, for commands, { idempotencyKey } as the third argument.", "error");
        } else {
          const entries = fields(input).map(([field, value]) => [field, value.type === "Literal" ? value.value :
            value.type === "ObjectExpression" ? {} : value.type === "ArrayExpression" ? [] : dynamic]);
          const complete = !input || (input.type === "ObjectExpression" && entries.length === input.properties.length);
          const props = fields(options);
          const id = props.find(([name]) => name === "idempotencyKey")?.[1];
          const uncertain = options && (options.type !== "ObjectExpression" || props.length < options.properties.length);
          const idempotencyKey = id?.type === "Literal" ? id.value : id || uncertain ? dynamic : undefined;
          const issue = props.some(([name]) => name !== "idempotencyKey") ||
              (options?.type === "ObjectExpression" && action.type === "metric") ||
              (options?.type === "ObjectExpression" && !props.length && !uncertain)
            ? "Only commands take options. Pass { idempotencyKey } and keep it stable across retries."
            : appInputIssue(action, Object.fromEntries(entries), idempotencyKey, complete);
          if (issue) report(at, "APP_INPUT", issue, "error");
        }
      }
      if (capability === "api" && method === "call" && key !== undefined && !manifest.services?.api?.includes(key)) {
        report(at, "UNDECLARED_API", "Add this action to services.api in milk.yaml. Find names with milk integrations --json and request access from an admin.", "error");
      }
      if (capability === "api" && method === "call" && key !== undefined && manifest.services?.api?.includes(key)) {
        const action = signatures ? signatures.get(key) : standardAction(key);
        if (action?.execution === "scheduled") {
          report(at, "API_SCHEDULED_ONLY", key + " is reserved for scheduled jobs. Read its report table with milk.from instead.", "error");
        }
        const input = call.arguments[1];
        const options = call.arguments[2];
        if (options?.type === "ObjectExpression") {
          const method = fields(options).find(([key]) => key === "method")?.[1];
          if (method?.type === "Literal" && (!["SLACK", "MCP", "GET", "POST"].includes(String(method.value)) ||
              (action && action.method !== method.value))) {
            report(at, "API_METHOD", "The requested method does not match " + key + ". Check the action in Milk.", "error");
          }
        }
        if (action && (!input || input.type === "ObjectExpression")) {
          const entries = fields(input).map(([field, value]) => [field, value.type === "Literal" ? value.value :
            value.type === "ObjectExpression" ? {} : value.type === "ArrayExpression" ? [] : dynamic]);
          const issue = inputIssue(action, Object.fromEntries(entries), !input || entries.length === input.properties.length);
          if (issue) report(at, "API_INPUT", issue, "error");
        } else if (input?.type === "Literal" || input?.type === "ArrayExpression") {
          report(at, "API_INPUT", "Pass a JSON object as the second argument to milk.api.call.", "error");
        }
      }
      if (capability === "env" && method === "get" && key !== undefined && !VariableNameSchema.safeParse(key).success) {
        report(at, "VARIABLE_NAME", "Use an uppercase public variable name, for example SITE_TITLE.", "error");
      }
      if (capability === "secrets" || capability === "secret" ||
          (capability === "env" && key !== undefined && sensitiveVariable.test(key))) {
        report(at, "SECRET_ACCESS", "Use milk.api.call with a configured action. Secrets stay on the server. milk.env.get reads public values only.", "error");
      }
      if ((capability === "email" || capability === "storage") && !manifest.services?.[capability]) {
        const declaration = capability === "email" ? "email: true" : "storage: { visibility: personal }";
        report(at, "UNDECLARED_SERVICE", "Add " + declaration + " under services in milk.yaml. Enable it in Studio before using it in production.");
      }
    }
    if (milk(target.object)) {
      usesSdk ??= at;
      if (method === "from") checkTable(at, literal(call.arguments[0]), "milk.from()");
    }
    if (!method) return;
    const chain = query(target.object);
    if (!chain) return;
    const { table, methods } = chain;
    function checkWritable(name?: string) {
      if (name && schema?.tables[name]?.visibility === "report") {
        report(at, "READ_ONLY_REPORT", "Only scheduled jobs can append report rows. Use select(), aggregate() or subscribe() here.", "error");
      }
    }
    if (!methods.length && ["insert", "update", "delete", "increment"].includes(method)) checkWritable(table);
    const first = call.arguments[0];
    const action = methods[0];
    if (methods.length === 0 && !tableMethods.includes(method)) {
      report(at, "SDK_METHOD", "Start a table call with " + tableMethods.join(", ") + ". Use select().eq(column, value) to filter.");
    } else if (action && tableMethods.includes(action) && !["single", "maybeSingle", "subscribe", "then"].some(name => methods.includes(name))
        && !queryMethods.includes(method)) {
      report(at, "SDK_METHOD", "Use eq(column, value) for filters, order(column) for sorting, or range(first, last) for paging. See milk guide.");
    }
    if (method === "range") {
      const last = call.arguments[1];
      if (first?.type === "Literal" && last?.type === "Literal" && (typeof first.value !== "number" || typeof last.value !== "number" ||
          !Number.isInteger(first.value) || !Number.isInteger(last.value) || first.value < 0 || first.value > 10000000 ||
          last.value < first.value || last.value - first.value >= 1000)) {
        report(at, "INVALID_RANGE", "Use zero-based inclusive page bounds, up to 1,000 rows. The first page is range(0, 999).");
      }
    }
    if ((method === "limit" && methods.includes("range")) || (method === "range" && methods.includes("limit"))) {
      report(at, "INVALID_RANGE", "Use range(first, last) or limit(count) separately.");
    }
    if (method === "limit" && action === "select" && table && schema?.tables[table]?.visibility === "report" &&
        !methods.some(name => ["range", "single", "maybeSingle", "then"].includes(name))) {
      report(at, "REPORT_PAGING", "limit() runs after download and can fail after 1,000 matches. " +
        "Use range(0, 0) for one row or range(0, count - 1) for a page. Filter by job on shared reports.");
    }
    function column(key?: string, mode: "write" | "number" | "read" = "read", name = table) {
      if (!schema || !name || !Object.hasOwn(schema.tables, name) || !key ||
          (mode === "read" && ["*", "id", "created_at", "user_id"].includes(key))) return;
      const columns = schema.tables[name].columns;
      if (!Object.hasOwn(columns, key)) {
        report(at, "UNKNOWN_COLUMN", "Check " + name + "." + key.slice(0, 64) + " against the schema. Never write generated columns.");
        return;
      }
      if (mode === "number" && columns[key] !== "number") {
        report(at, "NUMBER_REQUIRED", "Choose a numeric column for this operation. " + name + "." + key + " has type " + columns[key] + ".");
      }
      return columns[key];
    }
    function checkRow(name: string, row?: AnyNode) {
      for (const [key, value] of fields(row)) {
        const type = column(key, "write", name);
        if (!type || value.type !== "Literal" || value.value === null) continue;
        const expected = type === "text" ? "string" : type;
        if (expected !== "json" && typeof value.value !== expected) {
          report(at, "COLUMN_TYPE", "Use a " + expected + " value for " + name + "." + key + ".");
        }
      }
    }
    if (!methods.length && method === "increment") {
      // The appended row belongs to its own table, even when the counter table is dynamic.
      const append = fixedField(call.arguments[2], "append");
      const name = literal(fixedField(append, "table"));
      checkTable(at, name, "append.table");
      checkWritable(name);
      if (name) checkRow(name, fixedField(append, "values"));
    }
    if (!schema || !table || !Object.hasOwn(schema.tables, table)) return;
    if (method === "insert" || method === "update") {
      const rows = first?.type === "ArrayExpression" ? first.elements.slice(0, 100) : [first];
      for (const row of rows) checkRow(table, row ?? undefined);
    } else if (method === "aggregate") {
      for (const [, metric] of fields(first)) {
        for (const [key, value] of fields(metric)) if (key === "column") column(literal(value), "number");
      }
      for (const [key, value] of fields(call.arguments[1])) {
        if (key === "groupBy") column(literal(value));
        if (key === "window") for (const [field, arg] of fields(value)) if (field === "column") column(literal(arg));
      }
    } else if (method === "increment") column(literal(first), "number");
    else if (method === "select" || method === "eq" || method === "order") {
      for (const key of literal(first)?.split(",") ?? []) column(key.trim());
    }
  }

  for (const script of queue) {
    const source = script.inline ?? text(assets[script.file]);
    // Bound the cost of building ASTs for minified vendor bundles.
    if (source.length > 1024 * 1024 || (budget -= source.length + 256) < 0) {
      report(script, "ANALYSIS_LIMIT", "Script not analyzed. Split large bundles and check the app in a preview.");
      continue;
    }
    const where = (node: Node) => ({ file: script.file, line: script.line - 1 + (node.loc?.start.line ?? 1) });
    try {
      const tree = parse(source, { ecmaVersion: "latest", sourceType: script.type, locations: true });
      if (!sourceModule && script.type === "module") {
        modules.record(tree, script.inline === undefined ? script.file : undefined, where,
          (node, path) => asset(where(node), path, "module", true));
      }
      const time = script.execution;
      const ready = !time || !sdkTags.length || sdkTags.some(tag =>
        tag.timing === "sync" ? time.timing === "defer" || tag.order < time.order :
        tag.timing === "defer" && time.timing === "defer" && tag.order < time.order);
      const localMilk = tree.body.some(item =>
        (item.type === "VariableDeclaration" && item.declarations.some(d => d.id.type === "Identifier" && d.id.name === "milk")) ||
        (item.type === "ImportDeclaration" && item.specifiers.some(spec => spec.local.name === "milk")));
      ancestor(tree, {
        CallExpression(node) { inspectCall(node, where(node)); },
        AwaitExpression(node) {
          const methods = query(node.argument)?.methods;
          if (!methods) return;
          if (!methods.length) report(where(node), "MISSING_QUERY", "Call select() to load rows after milk.from(table).");
          else if (["delete", "update"].includes(methods[0]) && !methods.includes("eq")) {
            report(where(node), "MISSING_FILTER", "Milk rejects unfiltered writes. Add .eq(\"id\", row.id) before awaiting this query.");
          }
        },
        AssignmentExpression(node) {
          if (property(node.left) === "onsubmit") blockedForm(where(node));
        },
        ImportExpression(node) {
          report(where(node), "LAZY_ASSET", "Signed files expire five minutes after launch. Load modules at startup.");
        },
        NewExpression(node) {
          if (node.callee.type === "Identifier" && ["Worker", "SharedWorker"].includes(node.callee.name)) {
            report(where(node), "BLOCKED_WORKER", "The player blocks workers. Use incremental in-page work or a scheduled database task.");
          }
        },
        MemberExpression(node, _state, path) {
          if (milk(node.object)) {
            usesSdk ??= where(node);
            // A callback or a guarded branch may deliberately wait for the SDK.
            if (!ready && !(localMilk && node.object.type === "Identifier") && !node.optional &&
                !path.some(parent => /Function|IfStatement|ConditionalExpression|LogicalExpression|TryStatement|ChainExpression|Class/.test(parent.type))) {
              const race = time?.timing === "async" || sdkTags.some(tag => tag.timing === "async");
              report(where(node), "SDK_ORDER",
                'Load <script src="/sdk.js"></script> without async before using milk at startup.', race ? "warning" : "error");
            }
          }
          if (node.object.type === "Identifier" && node.object.name === "document" && property(node) === "cookie") {
            report(where(node), "BROWSER_STORAGE", "Cookies are unavailable. Use memory or a personal Milk table.");
          }
          if (node.object.type === "Identifier" && node.object.name === "navigator" && property(node) === "clipboard") {
            report(where(node), "BLOCKED_CLIPBOARD", "Clipboard access is unavailable. Offer a text area for copying.");
          }
        },
        Identifier(node) {
          if (node.name === "localStorage" || node.name === "sessionStorage" || node.name === "indexedDB") {
            report(where(node), "BROWSER_STORAGE", "Browser storage is unavailable. Use memory or a personal Milk table.");
          }
        },
      });
    } catch (error) {
      if (error instanceof SyntaxError && "loc" in error) {
        const { line, column } = error.loc as { line: number; column: number };
        const hint = script.type === "script" && /import|export|await/.test(error.message)
          ? ' Load ES modules with type="module".' : " Check delimiters and syntax before this position.";
        report({ file: script.file, line: script.line + line - 1 }, "JS_SYNTAX",
          "JavaScript cannot be parsed at column " + (column + 1) + "." + hint, "error");
      } else report(script, "ANALYSIS_LIMIT", "Script too complex to analyze. Test it in a preview.");
    }
  }
  modules.check((at, message) => report(at, "MISSING_EXPORT", message, "error"));
  if (!sdk && (usesSdk || manifest.services?.database || manifest.services?.email || manifest.services?.api?.length || manifest.services?.storage || manifest.connections)) {
    report(usesSdk ?? entry, "MISSING_SDK", 'Load <script src="/sdk.js"></script> first in <head>.');
  }
  return [...errors, ...warnings].filter(item => !sourceModule || item.file === sourceModule.file).slice(0, 32);
}
