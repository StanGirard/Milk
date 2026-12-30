import {
  MilkError,
  invalidResponse,
  isRecord,
  type JsonObject,
  type QueryArgs,
  type Metric, type ScopeOptions, type CounterOptions,
  type Transport,
} from "./transport.js";
import { subscribe } from "./subscribe.js";
import { services } from "./services.js";
import { filterValue, toolInput, writable, writableRow } from "./values.js";

type Row = Record<string, unknown>;
export type QueryError = { code: string; message: string };
type Failure = { data: null; error: QueryError };
type Result = { data: Row[]; error: null } | Failure;
interface Query extends PromiseLike<Result> {
  eq(column: string, value: unknown): Query;
  select(columns?: string): Query;
  order(column: string, options?: { ascending?: boolean }): Query;
  limit(count: number): Query;
  range(from: number, to: number): Query;
  single(): PromiseLike<{ data: Row; error: null } | Failure>;
  maybeSingle(): PromiseLike<{ data: Row | null; error: null } | Failure>;
}

type Plan = {
  args: QueryArgs;
  order: { column: string; ascending: boolean }[];
  limit?: number;
  page?: { offset: number; limit: number };
  problem?: MilkError;
};

const collator = new Intl.Collator(undefined, { sensitivity: "variant" });
const timestamp = /^\d{4}-\d\d-\d\dT/;

// A json column can mix types. Group them: numbers, then text, then the rest.
const kind = (value: unknown) => typeof value === "string" ? 1 : typeof value === "object" ? 2 : 0;

// Empty values stay last in both directions. ISO timestamps carry a variable
// number of decimals, so only their code units sort chronologically.
function compare(left: unknown, right: unknown, ascending: boolean) {
  const missing = Number(left == null) - Number(right == null);
  if (missing || left == null) return missing;
  let order = kind(left) - kind(right);
  if (order) {
    // Different types never compare by value.
  } else if (typeof left === "string" && typeof right === "string") {
    order = timestamp.test(left) && timestamp.test(right)
      ? Number(left > right) - Number(left < right) : collator.compare(left, right);
  } else if (typeof left === "object") {
    order = collator.compare(JSON.stringify(left), JSON.stringify(right));
  } else {
    order = Number(left) - Number(right);
  }
  return ascending ? order : -order;
}

// Apps show message to people. Developers get the likely cause in the console.
const hints: Record<string, string> = {
  READ_ONLY_REPORT: "Report tables are read-only for app users. Add an insert job under services.jobs in milk.yaml.",
  INVALID_DATA: "Check that the table, columns and value types match milk/schema.yaml. " +
    "id takes a UUID. Never write id, user_id or created_at.",
  FORBIDDEN: "Declare services.database or this connection in milk.yaml and publish again.",
  NO_DATABASE: "Declare services.database in milk.yaml and publish again.",
  TOO_MANY_ROWS: "One request handles up to 1,000 rows. Use range() for server pages, eq() for a subset or aggregate() for summaries.",
  QUERY_TOO_LARGE: "Select fewer columns or filter on id.",
};

function explain(what: string, error: QueryError) {
  const hint = hints[error.code];
  if (hint) console.warn("[milk] " + what + " · " + error.code + ". " + hint);
}

function query(transport: Transport, plan: Plan): Query {
  const { args } = plan;
  const failed = ({ code, message }: QueryError): Failure => ({ data: null, error: { code, message } });
  async function run(): Promise<Result> {
    if (plan.problem) return failed(plan.problem);
    if ((args.action === "update" || args.action === "delete") && !args.filters?.length) {
      return failed({ code: "FILTER_REQUIRED", message: "Use eq() before updating or deleting" });
    }
    if (plan.page) {
      try {
        const data = await transport.request("db.query", { ...args, page: { ...plan.page, order: plan.order } });
        if (!Array.isArray(data) || data.length > plan.page.limit || !data.every(isRecord)) throw invalidResponse();
        return { data, error: null };
      } catch (reason) {
        const error = reason instanceof MilkError ? reason : new MilkError("REQUEST_FAILED", "Opération impossible.");
        explain("range " + args.table, error);
        return failed(error);
      }
    }
    // Fetch the fields needed for ordering without exposing them in the result.
    const chosen = args.columns?.split(",").map((key) => key.trim());
    const extra = !chosen || chosen.includes("*") ? []
      : [...new Set(plan.order.map(({ column }) => column))].filter((key) => !chosen.includes(key));
    const columns = extra.length ? { columns: [...chosen!, ...extra].join(",") } : {};
    try {
      const data = await transport.request("db.query", { ...args, ...columns });
      if (!Array.isArray(data) || !data.every(isRecord))
        throw invalidResponse();
      const unknown = data.length ? plan.order.find(({ column }) => !Object.hasOwn(data[0]!, column)) : undefined;
      if (unknown) throw new MilkError("INVALID_QUERY", "Cannot order by unknown column " + unknown.column);
      const rows = plan.order.length ? [...data].sort((a, b) => {
        for (const { column, ascending } of plan.order) {
          const order = compare(a[column], b[column], ascending);
          if (order) return order;
        }
        return 0;
      }).slice(0, plan.limit) : data.slice(0, plan.limit);
      return { data: extra.length ? rows.map((row) =>
        Object.fromEntries(Object.entries(row).filter(([key]) => !extra.includes(key)))) : rows, error: null };
    } catch (error) {
      const failure = error instanceof MilkError
        ? error : new MilkError("REQUEST_FAILED", "Opération impossible.");
      explain(args.action + " " + args.table, failure);
      return failed(failure);
    }
  }

  // Each step creates an independent query. Awaiting one twice must
  // never repeat a write.
  let result: Promise<Result> | undefined;
  const derive = (change: Partial<Plan>) => query(transport, { ...plan, ...change });
  const refuse = (code: string, message: string) =>
    derive({ problem: plan.problem ?? new MilkError(code, message) });
  async function one(optional: boolean) {
    result ??= run();
    const { data, error } = await result;
    if (error) return failed(error);
    if (data.length === 1) return { data: data[0]!, error: null };
    if (!data.length && optional) return { data: null, error: null };
    const applied = args.action === "select" || !data.length ? "" : ". The " + args.action + " was applied";
    return failed(data.length
      ? { code: "MULTIPLE_ROWS", message: "Expected one row, received " + data.length + applied }
      : { code: "NO_ROWS", message: "Expected one row, received none" });
  }
  return {
    eq(column, value) {
      if (!column || value === undefined) {
        return refuse("INVALID_FILTER", "Invalid equality filter" + (column ? " on " + column : ""));
      }
      try {
        const filter = { column, value: filterValue(column, value) };
        return derive({ args: { ...args, filters: [...(args.filters ?? []), filter] } });
      } catch (error) {
        return derive({ problem: plan.problem ?? error as MilkError });
      }
    },
    // Writes already return their rows. This only narrows the columns.
    select(columns) {
      return columns === undefined ? derive({}) : derive({ args: { ...args, columns } });
    },
    order(column, { ascending = true } = {}) {
      return derive({ order: [...plan.order, { column, ascending }] });
    },
    range(from, to) {
      if (args.action !== "select" || plan.limit !== undefined || !Number.isSafeInteger(from) || from < 0 ||
          from > 10_000_000 || !Number.isSafeInteger(to) || to < from || to - from >= 1000) {
        return refuse("INVALID_QUERY", "Use range(first, last) for up to 1,000 selected rows without limit().");
      }
      return derive({ page: { offset: from, limit: to - from + 1 } });
    },
    limit(count) {
      if (plan.page) return refuse("INVALID_QUERY", "Choose limit() or range().");
      if (args.action !== "select") return refuse("INVALID_QUERY", "limit() only applies to select()");
      return Number.isSafeInteger(count) && count >= 0 ? derive({ limit: count })
        : refuse("INVALID_QUERY", "limit() expects zero or a positive integer");
    },
    single: () => one(false) as ReturnType<Query["single"]>,
    maybeSingle: () => one(true),
    then(resolve, reject) {
      result ??= run();
      return result.then(resolve, reject);
    },
  };
}

function namespace<T>(lookup: (key: string) => T): Record<string, T> {
  return new Proxy(Object.create(null), {
    get(_, key) {
      return typeof key === "string" && key !== "then"
        ? lookup(key)
        : undefined;
    },
  });
}

export function createClient(transport: Transport) {
  function start(table: string, action: QueryArgs["action"], values?: unknown) {
    const args: QueryArgs = { table, action };
    if (action !== "insert" && action !== "update") return query(transport, { args, order: [] });
    try {
      return query(transport, { args: { ...args, values: writable(values) }, order: [] });
    } catch (error) {
      return query(transport, { args, order: [], problem: error as MilkError });
    }
  }
  return {
    ...services(transport),
    auth: {
      async getUser() {
        const user = await transport.request("auth.user", {});
        if (!isRecord(user)) throw invalidResponse();
        const { id, name, email } = user;
        if (
          typeof id !== "string" ||
          typeof name !== "string" ||
          typeof email !== "string"
        ) {
          throw invalidResponse();
        }
        if (user.publicFields === undefined) return { id, name, email };
        const key = /^[a-z][a-z0-9_]{0,62}$/;
        if (id !== "public" || !isRecord(user.publicFields) ||
            !Object.entries(user.publicFields).every(([table, fields]) => key.test(table) &&
              Array.isArray(fields) && fields.every(field => typeof field === "string" && key.test(field)))) {
          throw invalidResponse();
        }
        return { id, name, email, publicFields: user.publicFields as Record<string, string[]> };
      },
    },
    from(table: string) {
      return {
        async describe() {
          const result = await transport.request("db.query", { table, action: "describe" });
          if (!Array.isArray(result) || result.length !== 1 || !isRecord(result[0])) throw invalidResponse();
          const { columns, visibility } = result[0];
          if ((visibility !== "personal" && visibility !== "team" && visibility !== "report") || !isRecord(columns) ||
              !Object.entries(columns).every(([key, kind]) => /^[a-z][a-z0-9_]{0,62}$/.test(key) &&
                typeof kind === "string" && ["number", "text", "boolean", "json"].includes(kind))) throw invalidResponse();
          return { visibility, columns: columns as Record<string, "number" | "text" | "boolean" | "json"> };
        },
        subscribe: (refresh: () => void | Promise<void>, onError?: (error: unknown) => void) =>
          subscribe(transport, table, refresh, onError),
        aggregate: (metrics: Record<string, Metric>, options: ScopeOptions = {}) => query(transport, {
          args: { ...options, table, action: "aggregate", metrics }, order: [],
        }),
        increment(column: string, by: number, options: CounterOptions) {
          const args: QueryArgs = { table, action: "increment" };
          try {
            const increment = { ...options, column, by };
            const { append } = increment;
            if (append !== undefined) increment.append = { ...append, values: writableRow(append?.values) };
            return query(transport, { args: { ...args, increment }, order: [] });
          } catch (error) {
            return query(transport, { args, order: [], problem: error as MilkError });
          }
        },
        select: (columns?: string) => start(table, "select").select(columns),
        insert: (values: JsonObject | JsonObject[]) => start(table, "insert", values),
        update: (values: JsonObject) => start(table, "update", values),
        delete: () => start(table, "delete"),
      };
    },
    connections: namespace((alias) =>
      namespace(
        (tool) =>
          async (input: JsonObject = {}) =>
            transport.request("connections.call", { alias, tool, input: toolInput(input) }),
      ),
    ),
  };
}

export type MilkClient = ReturnType<typeof createClient>;
