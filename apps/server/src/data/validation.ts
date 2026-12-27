import {
  DatabaseSchemaSchema, DbQuerySchema, SeedSchema,
  type DatabaseSchema, type DbQuery,
} from "../../../../packages/core/src/index.js";

export class DataError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function invalid(): never {
  throw new DataError(400, "INVALID_DATA", "Invalid database definition or query");
}

export function conflict(): never {
  throw new DataError(409, "INCOMPATIBLE_SCHEMA", "Incompatible database revision");
}

type Table = DatabaseSchema["tables"][string];
const generated = { id: "text", user_id: "text", created_at: "text" } as const;
// These names change how PostgREST parses paths/filters, or identify system columns.
const reserved = new Set([
  "constructor", "prototype", "rpc", "select", "columns", "on_conflict",
  "order", "limit", "offset", "and", "or", "ctid", "oid", "xmin", "xmax",
  "cmin", "cmax", "tableoid",
]);

export function definition(value: unknown) {
  const parsed = DatabaseSchemaSchema.safeParse(value);
  if (!parsed.success) invalid();
  for (const [name, table] of Object.entries(parsed.data.tables)) {
    if (reserved.has(name) || Object.keys(table.columns).some(key => reserved.has(key))) invalid();
  }
  return parsed.data;
}

export function extendsSchema(previous: DatabaseSchema, next: DatabaseSchema) {
  for (const [name, table] of Object.entries(previous.tables)) {
    const target = next.tables[name];
    if (target?.visibility !== table.visibility) conflict();
    for (const [key, type] of Object.entries(table.columns)) {
      if (target.columns[key] !== type) conflict();
    }
  }
}

function validateValue(columns: Table["columns"], key: string, value: unknown) {
  if (!Object.hasOwn(columns, key)) invalid();
  const type = columns[key];
  if (value !== null && type !== "json" && typeof value !== (type === "text" ? "string" : type)) invalid();
}

function validateRow(table: Table, row: Record<string, unknown>) {
  if (!Object.keys(row).length) invalid();
  for (const [key, value] of Object.entries(row)) validateValue(table.columns, key, value);
}

export function validateSeed(schema: DatabaseSchema, value: unknown) {
  const parsed = SeedSchema.safeParse(value);
  if (!parsed.success) invalid();
  for (const [name, rows] of Object.entries(parsed.data)) {
    if (!Object.hasOwn(schema.tables, name)) invalid();
    for (const row of rows) validateRow(schema.tables[name], row);
  }
  return parsed.data;
}

const methods = { select: "GET", insert: "POST", delete: "DELETE", update: "PATCH" };

export function requestFor(schema: DatabaseSchema, input: DbQuery) {
  const parsed = DbQuerySchema.safeParse(input);
  if (!parsed.success) invalid();
  const { table, action, columns, values, filters = [] } = parsed.data;
  if (!Object.hasOwn(schema.tables, table)) invalid();
  const target = schema.tables[table];
  const readable = { ...generated, ...target.columns };
  // Never pass a wildcard to the server. A later release may have added fields.
  const fields = columns === undefined || columns.trim() === "*"
    ? Object.keys(readable) : columns.split(",").map(key => key.trim());
  if (fields.some(key => !Object.hasOwn(readable, key))) invalid();
  const params = new URLSearchParams({ select: fields.join(",") });
  if ((action === "update" || action === "delete") && !filters.length) invalid();
  if (action === "insert" && filters.length) invalid();
  for (const { column, value } of filters) {
    validateValue(readable, column, value);
    const literal = target.columns[column] === "json" ? JSON.stringify(value) : String(value);
    params.append(column, value === null ? "is.null" : "eq." + literal);
  }

  if (action === "insert" || action === "update") {
    if (!values || (action === "update" && Array.isArray(values))) invalid();
    const rows = Array.isArray(values) ? values : [values];
    if (!rows.length) invalid();
    for (const row of rows) validateRow(target, row);
    // Specify bulk columns explicitly so sparse rows work without expanding
    // the payload to a potentially huge dense matrix in memory.
    if (Array.isArray(values)) {
      params.set("columns", [...new Set(rows.flatMap(row => Object.keys(row)))].join(","));
    }
  } else if (values !== undefined) invalid();
  return { path: "/" + table + "?" + params, method: methods[action], body: JSON.stringify(values) };
}
