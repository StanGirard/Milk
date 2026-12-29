import { escapeIdentifier as ident } from "pg";
import type { DbQuery } from "../../../../packages/core/src/index.js";
import { invalid } from "./validation.js";

type Bind = (value: unknown) => string;
type Fields = Record<string, string>;

// These fragments only run inside analytics(), after scope resolution, under
// the tenant role and its RLS policies. source is already schema-qualified.
export function browseSQL(input: NonNullable<DbQuery["browse"]>, source: string, fields: Fields, bind: Bind) {
  const { columns, filter, search, sort, descending, offset, limit } = input;
  if (columns.some(c => !Object.hasOwn(fields, c) || c === "user_id" || fields[c] === "json")) invalid();
  const projection = input.includeId && !columns.includes("id") ? ["id", ...columns] : columns;
  const select = "select " + projection.map(ident).join(",") + " from " + source;
  let where = "";
  if (search) {
    const term = bind(search);
    where = " where " + (filter ? [filter] : columns)
      .map(c => "strpos(lower(" + ident(c) + "::text),lower(" + term + "::text))>0").join(" or ");
  }
  // Request one extra row to establish whether a next page exists.
  const order = sort ? ident(sort) + (descending ? " desc" : " asc") + " nulls last" : "created_at desc";
  return select + where + " order by " + order + (sort === "id" ? "" : ",id desc") +
    " limit " + bind(limit + 1) + " offset " + bind(offset);
}

const aggregates = { count: "count(*)", sum: "sum(amount)", avg: "avg(amount)", min: "min(amount)", max: "max(amount)" };

// bucket = age in UTC dates for daily series. For indicators, 0 means the
// current period and 1 the previous period. Empty periods stay absent.
export function seriesSQL(input: NonNullable<DbQuery["series"]>, source: string, fields: Fields, bind: Bind) {
  const { column, operation, mode, days, compare } = input;
  if (column && (!Object.hasOwn(fields, column) || fields[column] !== "number")) invalid();
  const amount = column ? ident(column) : "1";
  const clauses = column ? [amount + " is not null"] : [];
  const today = "(now() at time zone 'UTC')::date";
  let bucket = "0";
  if (days) {
    const age = today + " - (created_at at time zone 'UTC')::date";
    clauses.push("created_at >= ((" + today + " - " + bind(days * (compare ? 2 : 1) - 1) +
      "::int)::timestamp at time zone 'UTC')", "created_at <= now()");
    if (mode === "daily") bucket = age;
    else if (compare) bucket = "case when " + age + " < " + bind(days) + "::int then 0 else 1 end";
  }
  const from = " from " + source + (clauses.length ? " where " + clauses.join(" and ") : "");
  if (!days && operation === "latest") {
    return "select (row_number() over (order by created_at desc,id desc)-1)::int as bucket,created_at," +
      amount + " as value" + from + " order by created_at desc,id desc limit " + (compare ? 2 : 1);
  }
  const points = "with points as (select id,created_at," + bucket + " as bucket," + amount + " as amount" + from + ") ";
  return points + (operation === "latest"
    ? "select distinct on (bucket) bucket,created_at,amount as value from points order by bucket desc,created_at desc,id desc"
    : "select bucket,max(created_at) as created_at," + aggregates[operation] + "::float8 as value from points group by bucket order by bucket desc");
}
