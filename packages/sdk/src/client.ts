import {
  MilkError,
  invalidResponse,
  isRecord,
  type JsonObject,
  type QueryArgs,
  type Transport,
} from "./transport.js";

type Row = Record<string, unknown>;
type Result =
  | { data: Row[]; error: null }
  | { data: null; error: { code: string; message: string } };
interface Query extends PromiseLike<Result> {
  eq(column: string, value: unknown): Query;
}

function query(transport: Transport, args: QueryArgs): Query {
  async function run(): Promise<Result> {
    if (
      (args.action === "update" || args.action === "delete") &&
      !args.filters?.length
    ) {
      return {
        data: null,
        error: {
          code: "FILTER_REQUIRED",
          message: "Use eq() before updating or deleting",
        },
      };
    }
    if (
      args.filters?.some(({ column, value }) => !column || value === undefined)
    ) {
      return {
        data: null,
        error: { code: "INVALID_FILTER", message: "Invalid equality filter" },
      };
    }
    try {
      const data = await transport.request("db.query", args);
      if (!Array.isArray(data) || !data.every(isRecord))
        throw invalidResponse();
      return { data, error: null };
    } catch (error) {
      const { code, message } =
        error instanceof MilkError
          ? error
          : new MilkError("REQUEST_FAILED", "Milk query failed");
      return { data: null, error: { code, message } };
    }
  }

  // Each filter creates an independent query. Awaiting one twice must
  // never repeat a write.
  let result: Promise<Result> | undefined;
  return {
    eq(column, value) {
      return query(transport, {
        ...args,
        filters: [...(args.filters ?? []), { column, value }],
      });
    },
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
  return {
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
        return { id, name, email };
      },
    },
    from(table: string) {
      return {
        select: (columns?: string) =>
          query(transport, {
            table,
            action: "select",
            ...(columns === undefined ? {} : { columns }),
          }),
        insert: (values: JsonObject | JsonObject[]) =>
          query(transport, { table, action: "insert", values }),
        update: (values: JsonObject) =>
          query(transport, { table, action: "update", values }),
        delete: () => query(transport, { table, action: "delete" }),
      };
    },
    connections: namespace((alias) =>
      namespace(
        (tool) =>
          (input: JsonObject = {}) =>
            transport.request("connections.call", { alias, tool, input }),
      ),
    ),
  };
}

export type MilkClient = ReturnType<typeof createClient>;
