import { escapeIdentifier as ident, type PoolClient } from "pg";
import { DbQuerySchema, type DatabaseSchema, type DbQuery } from "../../../../packages/core/src/index.js";
import { isPortJson } from "../../../../packages/core/src/records.js";
import { DataError, invalid, maxRows, tooManyRows, validateRow, validateValue, writableTable } from "./validation.js";
import { browseSQL, seriesSQL } from "./blocks.js";

type Resolved = { schema: DatabaseSchema; profile: string; role: string; actorId: string; visitor?: boolean };
const functions = { sum: "sum", avg: "avg", min: "min", max: "max" };

// A bounded alternative to loading rows into the browser. Always execute as
// the same restricted role and subject as PostgREST, including in previews.
export async function analytics(client: PoolClient, scope: Resolved, input: DbQuery) {
  const request = DbQuerySchema.safeParse(input);
  if (!request.success) invalid();
  const { table, action, columns, increment, filters, metrics, groupBy, window } = request.data;
  if (!Object.hasOwn(scope.schema.tables, table) || !/^milk_data_[0-9a-f]{32}$/.test(scope.profile) ||
      scope.role !== scope.profile.replace("milk_data_", "milk_role_")) invalid();
  const source = ident(scope.profile) + "." + ident(table);
  const fields = scope.schema.tables[table].columns;
  const readable = { id: "text", created_at: "text", user_id: "text", ...fields } as Record<string, "boolean" | "number" | "text" | "json">;
  if (scope.visitor) delete readable.user_id;
  const params: unknown[] = [];
  function bind(value: unknown) {
    params.push(value);
    return "$" + params.length;
  }

  let sql: string;
  if (action === "series" && request.data.series) {
    sql = seriesSQL(request.data.series, source, readable, bind, scope.schema.tables[table].visibility);
  } else if (action === "browse" && request.data.browse) {
    sql = browseSQL(request.data.browse, source, readable, bind);
  } else if (action === "increment" && increment) {
    writableTable(scope.schema, table);
    const { id, column, by, min, max, append } = increment;
    if (fields[column] !== "number" || (min !== undefined && max !== undefined && max < min)) invalid();
    const selected = columns === undefined || columns.trim() === "*" ? Object.keys(readable) : columns.split(",").map(key => key.trim());
    if (selected.some(key => !Object.hasOwn(readable, key)) || (columns?.length ?? 0) > 8192) invalid();
    const expression = "coalesce(" + ident(column) + ",0)+" + bind(by) + "::float8";
    const where = ["id=" + bind(id)];
    if (min !== undefined) where.push(expression + ">=" + bind(min) + "::float8");
    if (max !== undefined) where.push(expression + "<=" + bind(max) + "::float8");
    if (append) where.push(expression + "<>coalesce(" + ident(column) + ",0)");
    sql = "update " + source + " set " + ident(column) + "=" + expression + " where " +
      where.join(" and ") + " returning " + selected.map(ident).join(",");
    if (append) {
      const target = writableTable(scope.schema, append.table);
      validateRow(target, append.values);
      const keys = Object.keys(append.values);
      const values = keys.map(key => {
        const value = append.values[key];
        return bind(target.columns[key] === "json" && value !== null ? JSON.stringify(value) : value);
      });
      // The update produces either one row or none. Derive the insert from
      // that result so a rejected adjustment cannot leave an orphan entry.
      sql = "with adjusted as (" + sql + "), appended as (insert into " +
        ident(scope.profile) + "." + ident(append.table) + " (" + keys.map(ident).join(",") + ") " +
        "select " + values.join(",") + " from adjusted) select * from adjusted";
    }
  } else if (action === "aggregate" && metrics) {
    if ((filters?.length ?? 0) > 24) invalid();
    const conditions = (filters ?? []).map(({ column, value }) => {
      validateValue(readable, column, value);
      const json = fields[column] === "json";
      return ident(column) + " is not distinct from " + bind(json ? JSON.stringify(value) : value) + (json ? "::jsonb" : "");
    });
    if (window) {
      const { column, from, to } = window;
      if (column === "id" || column === "user_id" || !["text", "number"].includes(readable[column])) invalid();
      validateValue(readable, column, from);
      validateValue(readable, column, to);
      if (column === "created_at" && [from, to].some(v => !Number.isFinite(Date.parse(String(v))))) invalid();
      conditions.push(ident(column) + ">=" + bind(from), ident(column) + "<" + bind(to));
    }
    const selected = Object.entries(metrics).map(([name, metric]) => {
      if (metric === "count") return "count(*)::float8 as " + ident(name);
      if (fields[metric.column] !== "number") invalid();
      return "coalesce(" + functions[metric.op] + "(" + ident(metric.column) + "),0)::float8 as " + ident(name);
    });
    if (groupBy) {
      if (!Object.hasOwn(readable, groupBy) || readable[groupBy] === "json") invalid();
      selected.unshift(ident(groupBy) + ' as "group"');
    }
    sql = "select " + selected.join(",") + " from " + source +
      (conditions.length ? " where " + conditions.join(" and ") : "") +
      (groupBy ? " group by 1 order by 1 nulls last limit " + (maxRows + 1) : "");
  } else invalid();

  await client.query("set local statement_timeout='5s'; set local lock_timeout='1500ms'");
  await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: scope.actorId })]);
  await client.query("set local role " + ident(scope.role));
  try {
    const { rows } = await client.query(sql, params);
    if (rows.length > maxRows) tooManyRows();
    // The pg driver decodes timestamptz as Date whereas the port takes only JSON.
    for (const row of rows) {
      for (const key of ["created_at", "group"]) if (row[key] instanceof Date) row[key] = row[key].toISOString();
    }
    if (!isPortJson(rows)) throw new DataError(413, "DATA_TOO_LARGE", "Query result exceeds port limits");
    return rows;
  } catch (error) {
    if (error instanceof Error && "code" in error && typeof error.code === "string" && error.code.startsWith("22")) invalid();
    throw error;
  }
}
