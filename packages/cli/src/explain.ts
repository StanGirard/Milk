import { parse } from "yaml";
import type { ZodError } from "zod";
import { identifier } from "../../core/src/project.js";
import { DatabaseSchemaSchema, type DatabaseSchema, type Files, type Manifest, type Seed } from "../../core/src/index.js";

type Issue = ZodError["issues"][number];
const quote = (value: unknown) => JSON.stringify(value);
// Column names from an existing model or spreadsheet are often camelCase or accented.
function renamed(name: string) {
  const plain = name.normalize("NFD").replace(/\p{M}/gu, "").replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
  return identifier.safeParse(plain).success ? " For example " + plain + "." : "";
}
const names = "Use lowercase letters, digits and _, starting with a letter (at most 63 characters).";
const kind = (value: unknown) => value === null ? "null" : Array.isArray(value) ? "list" : typeof value;

function lookup(value: unknown, path: PropertyKey[]): unknown {
  for (const key of path) {
    if (typeof value !== "object" || value === null) return;
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  return value;
}

// Report the deepest cause. A record wraps the problem of an invalid key.
const sorted = (error: ZodError) => error.issues.toSorted((a, b) => b.path.length - a.path.length);
const first = (error: ZodError): Issue => sorted(error)[0];
const unknownKeys = (issue: Issue) => issue.code === "unrecognized_keys" ? issue.keys.map(quote).join(", ") : undefined;

/** The path and general reason, for state files and other formats. */
export function describe(error: ZodError) {
  const issue = first(error);
  return (issue.path.join(".") || "content") + ": " + issue.message;
}

export function explainManifest(error: ZodError, value: unknown) {
  const issue = first(error);
  const [section, , field] = issue.path;
  const at = issue.path.join(".");
  const extra = unknownKeys(issue);
  if (extra) {
    return "Unknown key " + extra + (at ? " under " + at : "") + " in milk.yaml. " + (at === "services"
      ? "Use database, storage, email, api, jobs, imports and exports." : at === "services.database" ? "Use schema and, optionally, seed."
      : at.startsWith("connections") ? "Use connector, identity and allow."
      : "Use app, name, description, frontend, design, services and connections. Tables belong to the file named by services.database.schema.");
  }
  if (at.startsWith("services.email")) return "Set services.email to true. Add a Resend key only in Studio.";
  if (at.startsWith("services.storage")) return "Set services.storage.visibility to team or personal. Add S3 keys only in Studio.";
  if (at.startsWith("services.imports")) return at + " in milk.yaml: copy a definition from milk exchanges --json and choose allowed usage modes.";
  if (at.startsWith("services.exports")) return at + " in milk.yaml: declare a metric or insert operation. See exchanges in milk guide.";
  if (at.startsWith("services.jobs")) return at + " in milk.yaml: " + issue.message + ". See scheduled jobs in milk guide.";
  if (!at) return "milk.yaml must be a mapping with at least app: mon-app and frontend: web.";
  const found = lookup(value, issue.path);
  const received = found === undefined ? "is missing" : "is " + (quote(found)?.slice(0, 80) ?? kind(found));
  if (section === "app") {
    return "milk.yaml app " + received + ". Use a slug such as mon-app: lowercase letters, digits and single hyphens, starting with a letter (at most 63 characters).";
  }
  if (section === "frontend") {
    return "milk.yaml frontend " + received + ". Name the directory that holds the built index.html, such as web or dist, without ./ or ../. The project root itself cannot be published.";
  }
  if (section === "connections") {
    const hint = field === "connector" ? "Use name@version, such as crispy@1."
      : field === "identity" ? "Use identity: viewer." : field === "allow" ? "List at least one tool name."
      : "Use a lowercase alias with connector, identity: viewer and allow.";
    return "milk.yaml " + at + " " + received + ". " + hint;
  }
  if (section === "design" || section === "services") {
    return "milk.yaml " + at + " " + received + ". " + (at === "services" || at === "services.database"
      ? "Use services: { database: { schema: milk/schema.yaml } }."
      : "Use a file path relative to milk.yaml, such as " +
        (section === "design" ? "DESIGN.md" : "milk/schema.yaml") + ", without ./ or ../.");
  }
  return "milk.yaml " + at + " " + received + ". " + issue.message + ".";
}

// The data service rejects these names. They have a meaning in its queries.
const reserved = new Set([
  "constructor", "prototype", "rpc", "select", "columns", "on_conflict",
  "order", "limit", "offset", "and", "or", "ctid", "oid", "xmin", "xmax",
  "cmin", "cmax", "tableoid",
]);
const generated = ["id", "user_id", "created_at"];
const example = "tables: { notes: { visibility: personal, columns: { texte: text } } }";
const suggestions: Record<string, string> = {
  date: "Store dates as text, such as 2026-01-31.", datetime: "Store dates as text in ISO format.",
  timestamp: "Store dates as text in ISO format. created_at is automatic.",
  timestamptz: "Store dates as text in ISO format. created_at is automatic.",
  string: "Use text.", varchar: "Use text.", uuid: "Use text.", enum: "Use text.",
  int: "Use number.", integer: "Use number.", float: "Use number.", decimal: "Use number.", numeric: "Use number.",
  bool: "Use boolean.", object: "Use json.", array: "Use json.", jsonb: "Use json.",
};

/** A first schema often repeats one mistake. Name up to three at a time. */
export function explainSchema(error: ZodError, value: unknown, file: string) {
  const problems = [...new Set(sorted(error).map(issue => explainIssue(issue, value, file)))];
  return problems.slice(0, 3).join(" ") + (problems.length > 3 ? " " + (problems.length - 3) + " more to fix." : "");
}

function explainIssue(issue: Issue, value: unknown, file: string) {
  const [root, table, field, column] = issue.path.map(String);
  const found = lookup(value, issue.path);
  const extra = unknownKeys(issue);
  if (root === undefined) {
    return file + (extra ? " has an unknown key " + extra + " at its root. " : " needs a tables mapping. ") + "Example: " + example;
  }
  if (table === undefined) return file + " needs a tables mapping. Example: " + example;
  const name = "Table " + table;
  if (issue.code === "invalid_key" && field === undefined) return name + " in " + file + " has an invalid name. " + names + renamed(table);
  if (extra) return name + " in " + file + " has an unknown key " + extra + ". A table takes visibility and columns only.";
  if (field === "visibility") {
    return name + " in " + file + (found === undefined ? " needs a visibility" : " has visibility " + quote(found)) +
      ". Use personal (each member only sees their own rows), team (every member reads and edits all rows) or report (internal members read, jobs append).";
  }
  if (field !== "columns") return name + " in " + file + " must be a mapping. Example: " + example;
  if (column === undefined) return name + " in " + file + " needs columns, such as columns: { titre: text, fait: boolean }.";
  if (generated.includes(column)) {
    return "Remove " + table + "." + column + " from " + file + ". Milk creates id, user_id and created_at on every table.";
  }
  if (issue.code === "invalid_key") return "Column " + table + "." + column + " in " + file + " has an invalid name. " + names + renamed(column);
  const hint = typeof found === "string" ? suggestions[found.toLowerCase()] : "Write the type directly, such as " + column + ": text.";
  return "Column " + table + "." + column + " in " + file + " has type " + quote(found) +
    ". Use text, number, boolean or json." + (hint ? " " + hint : "");
}

export function reservedName(schema: DatabaseSchema, file: string) {
  for (const [table, { columns }] of Object.entries(schema.tables)) {
    const key = reserved.has(table) ? table : Object.keys(columns).find(name => reserved.has(name));
    if (key) {
      return (key === table ? "Table " : "Column " + table + ".") + key + " in " + file +
        " uses a name reserved by the data service. Rename it, for example " + (key === "order" ? "position" : key + "_value") + ".";
    }
  }
}

export function seedProblem(schema: DatabaseSchema, seed: Seed, file: string) {
  for (const [table, rows] of Object.entries(seed)) {
    if (!Object.hasOwn(schema.tables, table)) {
      return file + " fills an unknown table " + table + ". Declared tables: " + Object.keys(schema.tables).join(", ") + ".";
    }
    const { columns } = schema.tables[table];
    for (const [index, row] of rows.entries()) {
      const at = file + " · " + table + "[" + index + "]";
      if (!Object.keys(row).length) return at + " is empty. Give at least one column.";
      for (const [key, value] of Object.entries(row)) {
        if (!Object.hasOwn(columns, key)) {
          return at + " has an unknown column " + key + ". Declared columns: " + Object.keys(columns).join(", ") + ".";
        }
        const type = columns[key];
        if (value !== null && type !== "json" && typeof value !== (type === "text" ? "string" : type)) {
          return at + "." + key + " is a " + kind(value) + ". The column expects " + type + " or null.";
        }
      }
    }
  }
}

export function explainSeed(error: ZodError | undefined, file: string) {
  const [table, row, column] = error ? first(error).path.map(String) : [];
  if (column && generated.includes(column)) {
    return "Remove " + column + " from " + file + " · " + table + "[" + row + "]. Milk fills id, user_id and created_at.";
  }
  return file + " must map each table to a list of rows. Example: { \"notes\": [{ \"texte\": \"Exemple\" }] }";
}

// Compare the way the data service does. Published fields can only grow.
export function schemaChanges(previous: DatabaseSchema, next: DatabaseSchema) {
  const problems: string[] = [];
  for (const [name, table] of Object.entries(previous.tables)) {
    if (!Object.hasOwn(next.tables, name)) {
      problems.push("table " + name + " was removed");
      continue;
    }
    const target = next.tables[name];
    if (target.visibility !== table.visibility) {
      problems.push("table " + name + " changed from " + table.visibility + " to " + target.visibility);
    }
    for (const [key, type] of Object.entries(table.columns)) {
      if (!Object.hasOwn(target.columns, key)) problems.push("column " + name + "." + key + " was removed");
      else if (target.columns[key] !== type) {
        problems.push("column " + name + "." + key + " changed from " + type + " to " + target.columns[key]);
      }
    }
  }
  return problems;
}

type Stored = { manifest: Manifest; source: Files };
function storedSchema({ manifest, source }: Stored) {
  const file = manifest.services?.database?.schema;
  if (!file || !Object.hasOwn(source, file)) return;
  try {
    return DatabaseSchemaSchema.parse(parse(Buffer.from(source[file], "base64").toString(), { maxAliasCount: 0, logLevel: "silent" }));
  } catch { /* Explain without details. */ }
}

/** Compare a refused revision with the live project it was meant to replace. */
export function incompatible(live: Stored, next: Stored) {
  const [previous, wanted] = [storedSchema(live), storedSchema(next)];
  const problems = previous ? schemaChanges(previous, wanted ?? { tables: {} }) : [];
  return "Published tables and columns keep their name, type and visibility. " + (problems.length
    ? "In this revision " + problems.slice(0, 5).join(", ") + ". Restore " + (problems.length > 1 ? "them" : "it") +
      " and add new fields instead."
    : "Another version already uses one of these names with a different type or visibility. Choose a new name.");
}
