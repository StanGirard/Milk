// Node only. Parse the files the player actually loads, never execute app code.
// The CLI and the server use the same rules, including for compiled frontends.
import { posix } from "node:path";
import { parse, type AnyNode, type CallExpression, type Node } from "acorn";
import { simple } from "acorn-walk";
import { Parser } from "htmlparser2";
import type { DeployInput, Diagnostic } from "./api.js";
import { jobIssue } from "./schedules.js";
import type { DatabaseSchema } from "./project.js";

type Location = { file: string; line: number };
type Script = Location & { type: "module" | "script"; inline?: string };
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

export function blockers(findings: Diagnostic[]) {
  return findings.filter(item => item.severity === "error")
    .slice(0, 5).map(({ file, line, code, message }) => file + ":" + line + " [" + code + "] " + message).join("\n");
}

export function analyze({ assets, manifest }: Pick<DeployInput, "assets" | "manifest">, schema?: DatabaseSchema) {
  const frontend = manifest.frontend.replace(/\/$/, "") + "/";
  const errors: Diagnostic[] = [];
  const warnings: Diagnostic[] = [];
  const seen = new Set<string>();
  const queue: Script[] = [];
  let budget = 3 * 1024 * 1024;
  let sdk = false;
  let usesSdk: Location | undefined;
  let importMap = false;
  const entry = { file: "index.html", line: 1 };
  function report(at: Location, code: string, message: string, severity: Severity = "warning") {
    const list = severity === "error" ? errors : warnings;
    if (list.length >= 32 || list.some(item => item.code === code && item.line === at.line &&
          item.file === frontend + at.file && item.message === message)) return;
    list.push({ code, message, severity, file: (frontend + at.file).slice(0, 300), line: at.line });
  }
  for (const [name, job] of Object.entries(manifest.services?.jobs ?? {})) {
    const issue = jobIssue(job, schema);
    if (issue) errors.push({ file: "milk.yaml", line: 1, severity: "error", code: "INVALID_JOB", message: name + " · " + issue });
  }
  function asset(at: Location, value: string, type?: Script["type"], imported = false) {
    const url = value.trim().split(/[?#]/, 1)[0];
    if (url === "/sdk.js" && type) {
      sdk = true;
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
      if (!importMap) report(at, "BARE_IMPORT", "Bundle this package or import a relative file starting with ./ or ../.", severity);
      return;
    }
    let file;
    try {
      file = posix.join(posix.dirname(at.file), decodeURIComponent(url));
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
      queue.push({ file, type, line: 1 });
    }
  }

  function blockedForm(at: Location) {
    report(at, "BLOCKED_FORM", 'Use a button with type="button" and form.reportValidity() in its click handler. The player blocks form submission.');
  }
  function blockedNavigation(at: Location) {
    report(at, "BLOCKED_NAVIGATION", "Navigating away closes the player. Keep views on one page and use fragment links.");
  }
  const page = text(assets["index.html"]);
  let cursor = 0, line = 1, ignored = 0;
  let inline: { type: Script["type"]; offset: number; line: number } | undefined;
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
      if (name === "form" && ("onsubmit" in attrs || attrs.action)) blockedForm(at);
      if (name === "a" && attrs.href && !attrs.href.startsWith("#")) {
        if ("download" in attrs) report(at, "BLOCKED_DOWNLOAD", "Downloads are blocked. Offer a text area for copying data.");
        else blockedNavigation(at);
      }
      if (name === "script") {
        const mime = attrs.type?.split(";")[0].trim().toLowerCase();
        if (mime === "importmap") importMap = true;
        if ("nomodule" in attrs || (mime && mime !== "module" && !/^(?:text|application)\/(?:java|ecma)script$/.test(mime))) return;
        const type = mime === "module" ? "module" : "script";
        if (attrs.src !== undefined) asset(at, attrs.src, type);
        else inline = { type, offset: html.endIndex + 1, line: lineAt(html.endIndex + 1) };
      } else if (name === "link" && /\bstylesheet\b/i.test(attrs.rel) && attrs.href) asset(at, attrs.href);
      else if (name === "img" && attrs.src) asset(at, attrs.src);
      else if (name === "input" && ["item", "length", "namedItem"].includes(attrs.name)) {
        report(at, "FIELD_NAME", "Use form.elements.namedItem(name) to read fields named item, length or namedItem.");
      }
    },
    onclosetag(name) {
      if (name === "template" || name === "noscript") ignored--;
      if (name !== "script" || !inline) return;
      queue.push({ file: entry.file, type: inline.type, line: inline.line, inline: page.slice(inline.offset, html.startIndex) });
      inline = undefined;
    },
  });
  html.end(page);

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
    if (target.object.type === "MemberExpression" && milk(target.object.object)) {
      const capability = property(target.object);
      if (capability === "email" || capability === "storage" || capability === "auth") usesSdk ??= at;
      if ((capability === "email" || capability === "storage") && !manifest.services?.[capability]) {
        const declaration = capability === "email" ? "email: true" : "storage: { visibility: personal }";
        report(at, "UNDECLARED_SERVICE", "Add " + declaration + " under services in milk.yaml. Enable it in Studio before using it in production.");
      }
    }
    if (milk(target.object)) {
      usesSdk ??= at;
      if (method === "from") {
        const table = literal(call.arguments[0]);
        if (table && !Object.hasOwn(schema?.tables ?? {}, table)) {
          report(at, "UNKNOWN_TABLE", "Declare " + JSON.stringify(table.slice(0, 80)) + " in the database schema or correct milk.from().");
        }
      }
    }
    if (!method || !["select", "order", "eq", "insert", "update", "increment"].includes(method)) return;
    let parent = target.object;
    for (let depth = 0; depth < 16 && parent.type === "CallExpression" && parent.callee.type === "MemberExpression"; depth++) {
      if (property(parent.callee) === "from" && milk(parent.callee.object)) {
        const table = literal(parent.arguments[0]);
        if (!schema || !table || !Object.hasOwn(schema.tables, table)) return;
        const first = call.arguments[0];
        const writes = method === "insert" || method === "update";
        const keys = writes
          ? first?.type === "ObjectExpression" ? first.properties.flatMap(field => {
            if (field.type !== "Property" || field.computed) return [];
            return [field.key.type === "Identifier" ? field.key.name : literal(field.key)];
          }) : []
          : literal(first)?.split(",").map(key => key.trim()) ?? [];
        for (const key of keys) {
          if (!key || key === "*" || (!writes && ["id", "created_at", "user_id"].includes(key))) continue;
          if (!Object.hasOwn(schema.tables[table].columns, key)) {
            report(at, "UNKNOWN_COLUMN", "Check " + table + "." + key.slice(0, 64) + " against the schema. Never write generated columns.");
          }
        }
        return;
      }
      parent = parent.callee.object;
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
    function module(node: Node, path: AnyNode | null | undefined) {
      const url = path && literal(path);
      if (url) asset(where(node), url, "module", true);
    }
    try {
      const tree = parse(source, { ecmaVersion: "latest", sourceType: script.type, locations: true });
      simple(tree, {
        ImportDeclaration(node) { module(node, node.source); },
        ExportNamedDeclaration(node) { module(node, node.source); },
        ExportAllDeclaration(node) { module(node, node.source); },
        CallExpression(node) { inspectCall(node, where(node)); },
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
        MemberExpression(node) {
          if (milk(node.object)) usesSdk ??= where(node);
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
  if (!sdk && (usesSdk || manifest.services?.database || manifest.services?.email || manifest.services?.storage || manifest.connections)) {
    report(usesSdk ?? entry, "MISSING_SDK", 'Load <script src="/sdk.js"></script> first in <head>.');
  }
  return [...errors, ...warnings].slice(0, 32);
}
