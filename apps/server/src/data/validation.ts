import { parse } from "yaml";
import { reservedNames } from "../../../../packages/core/src/schema-change.js";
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
export { reservedNames };

export function reservedName({ tables }: DatabaseSchema) {
  return Object.entries(tables).flatMap(([name, { columns }]) => [name, ...Object.keys(columns)])
    .find(name => reservedNames.includes(name));
}

export function definition(value: unknown) {
  const parsed = DatabaseSchemaSchema.safeParse(value);
  if (!parsed.success || reservedName(parsed.data)) invalid();
  return parsed.data;
}

export function revisionSchema(file: string) {
  return definition(parse(Buffer.from(file, "base64").toString("utf8"), { maxAliasCount: 0, logLevel: "error" }));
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

export function validateValue(columns: Table["columns"], key: string, value: unknown) {
  if (!Object.hasOwn(columns, key)) invalid();
  const type = columns[key];
  if (value !== null && type !== "json" && typeof value !== (type === "text" ? "string" : type)) invalid();
}

export function writableTable(schema: DatabaseSchema, table: string) {
  if (!Object.hasOwn(schema.tables, table)) invalid();
  const target = schema.tables[table];
  if (target.visibility === "report") throw new DataError(403, "READ_ONLY_REPORT", "Only a job can append to a report");
  return target;
}

export function validateRow(table: Table, row: Record<string, unknown>) {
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

export const maxRows = 1000;
const maxTargetBytes = 8192;

export function tooManyRows(): never {
  throw new DataError(413, "TOO_MANY_ROWS", "Database query exceeds 1000 rows");
}

function checkTarget(value: string) {
  if (Buffer.byteLength(value) > maxTargetBytes) {
    throw new DataError(413, "QUERY_TOO_LARGE", "Encoded database query exceeds 8192 bytes");
  }
}

const methods = { select: "GET", insert: "POST", delete: "DELETE", update: "PATCH" };

export function requestFor(schema: DatabaseSchema, input: DbQuery, visitor = false) {
  const parsed = DbQuerySchema.safeParse(input);
  if (!parsed.success) invalid();
  const { table, action, columns, values, filters = [], page } = parsed.data;
  if (action === "aggregate" || action === "increment" || action === "series" || action === "browse" || action === "describe") invalid();
  if (!Object.hasOwn(schema.tables, table)) invalid();
  const target = action === "select" ? schema.tables[table] : writableTable(schema, table);
  const readable = { ...(visitor ? { id: "text", created_at: "text" } as const : generated), ...target.columns };
  // Never pass a wildcard to the server. A later release may have added fields.
  if (columns) checkTarget(columns);
  const fields = columns === undefined || columns.trim() === "*"
    ? Object.keys(readable) : columns.split(",").map(key => key.trim());
  if (fields.some(key => !Object.hasOwn(readable, key))) invalid();
  const params = new URLSearchParams({ select: fields.join(",") });
  if (page) {
    const order = page.order?.slice() ?? [];
    if (!order.some(o => o.column === "id")) order.push({ column: "id", ascending: true });
    if (order.some(o => !Object.hasOwn(readable, o.column))) invalid();
    params.set("order", order.map(o => o.column + (o.ascending ? ".asc" : ".desc") + ".nullslast").join(","));
    params.set("limit", String(page.limit));
    params.set("offset", String(page.offset));
  }
  if ((action === "update" || action === "delete") && !filters.length) invalid();
  if (action === "insert" && filters.length) invalid();
  for (const { column, value } of filters) {
    validateValue(readable, column, value);
    const literal = target.columns[column] === "json" ? JSON.stringify(value) : String(value);
    // Bound before percent encoding and stop accumulating as soon as the
    // combined target exceeds the budget (including multibyte values).
    checkTarget(literal);
    params.append(column, value === null ? "is.null" : "eq." + literal);
    checkTarget(params.toString());
  }

  if (action === "insert" || action === "update") {
    if (!values || (action === "update" && Array.isArray(values))) invalid();
    const rows = Array.isArray(values) ? values : [values];
    if (!rows.length) invalid();
    if (rows.length > maxRows) tooManyRows();
    for (const row of rows) validateRow(target, row);
    // Specify bulk columns explicitly so sparse rows work without expanding
    // the payload to a potentially huge dense matrix in memory.
    if (Array.isArray(values)) {
      params.set("columns", [...new Set(rows.flatMap(row => Object.keys(row)))].join(","));
    }
  } else if (values !== undefined) invalid();
  const path = "/" + table + "?" + params;
  checkTarget(path);
  return { path, method: methods[action], body: JSON.stringify(values) };
}
