import type { DbQuery } from "../../core/src/port.js";

// Structural equivalents of core's JSON request fields keep this entry standalone.
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = Record<string, Json>;

export type Metric = "count" | { op: "sum" | "avg" | "min" | "max"; column: string };
export type ScopeOptions = { groupBy?: string; window?: { column: string; from: string | number; to: string | number } };
export type CounterOptions = {
  id: string;
  min?: number;
  max?: number;
  append?: { table: string; values: JsonObject };
};
export type QueryArgs = ScopeOptions & {
  table: string;
  action: "select" | "insert" | "update" | "delete" | "increment" | "aggregate";
  metrics?: Record<string, Metric>;
  increment?: CounterOptions & { column: string; by: number };
  page?: { offset: number; limit: number; order?: { column: string; ascending: boolean }[] };
  columns?: string;
  values?: JsonObject | JsonObject[];
  filters?: { column: string; value: unknown }[];
};

type Operations = {
  "auth.user": Record<string, never>;
  "db.query": QueryArgs | { table: string; action: "describe" } | { table: string; action: "series"; series: NonNullable<DbQuery["series"]> }
    | { table: string; action: "browse"; browse: NonNullable<DbQuery["browse"]> };
  "db.watch": { table: string; cursor?: string };
  "connections.call": { alias: string; tool: string; input: JsonObject };
  "env.get": { name: string };
  "api.call": { name: string; input: JsonObject };
  "apps.call": { name: string; input: JsonObject; idempotencyKey?: string };
  "services.status": Record<string, never>;
  "email.send": { to: string; subject: string; text: string; idempotencyKey?: string };
  "storage.upload": { name: string; type: string; base64: string };
  "storage.list": { before?: string; limit?: number; imagesOnly?: boolean };
  "storage.get": { id: string };
  "storage.remove": { id: string };
  "app.report": { message: string; file?: string; line?: number };
};

export interface Transport {
  request<K extends keyof Operations>(
    op: K,
    args: Operations[K],
    signal?: AbortSignal,
  ): Promise<unknown>;
}

export class MilkError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "MilkError";
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === "[object Object]";
}

// MessagePort can carry more than the JSON values allowed on the wire.
// Walk iteratively so a cyclic or deeply nested reply cannot exhaust the stack.
export function isJson(value: unknown): value is Json {
  const stack: { item: unknown; leaving?: boolean }[] = [{ item: value }];
  // Only a reference to an active ancestor forms a cycle. A completed
  // subtree can be shared, and only needs to be validated once.
  const state = new Map<object, "active" | "done">();
  while (stack.length) {
    const { item, leaving } = stack.pop()!;
    if (
      item === null ||
      typeof item === "string" ||
      typeof item === "boolean" ||
      Number.isFinite(item)
    )
      continue;
    if (!Array.isArray(item) && !isRecord(item)) return false;
    if (leaving) {
      state.set(item, "done");
      continue;
    }
    if (state.get(item) === "active") return false;
    if (state.has(item)) continue;
    state.set(item, "active");
    stack.push({ item, leaving: true });
    for (const child of Object.values(item)) stack.push({ item: child });
  }
  return true;
}

export function invalidResponse() {
  return new MilkError("INVALID_RESPONSE", "Réponse inattendue de Milk.");
}

type Pending = {
  cleanup: () => void;
  send: () => void;
  resolve: (value: unknown) => void;
  reject: (error: MilkError) => void;
  timer: ReturnType<typeof setTimeout>;
};

// Apps often show these messages directly, like the ones from the server.
const disconnected = () =>
  new MilkError("DISCONNECTED", "Connexion à Milk interrompue. Rechargez la page.");

export function createPortTransport({
  timeoutMs = 30000,
  maxPending = 128,
} = {}) {
  if (
    !Number.isSafeInteger(maxPending) ||
    maxPending < 1 ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2147483647
  ) {
    throw new RangeError("Invalid Milk transport limits");
  }
  let port: MessagePort | undefined;
  let closed: MilkError | undefined;
  let sequence = 0;
  // The same limit and deadline apply while waiting for the parent.
  const pending = new Map<string, Pending>();

  function take(id: string) {
    const entry = pending.get(id);
    if (entry) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.cleanup();
    }
    return entry;
  }

  function receive({ data: response }: MessageEvent<unknown>) {
    if (!isRecord(response)) return;
    if (
      response["type"] === "milk:disconnect" &&
      response["v"] === 1 &&
      Object.keys(response).length === 2
    ) {
      close();
      return;
    }
    const { id, ok, data, error } = response;
    if (typeof id !== "string") return;
    const entry = take(id);
    if (!entry) return;
    if (ok === true && Object.keys(response).length === 3 && isJson(data)) {
      entry.resolve(data);
      return;
    }
    if (
      ok === false &&
      Object.keys(response).length === 3 &&
      isRecord(error) &&
      Object.keys(error).length === 2
    ) {
      const { code, message } = error;
      if (typeof code === "string" && code && typeof message === "string") {
        entry.reject(new MilkError(code, message));
        return;
      }
    }
    entry.reject(invalidResponse());
  }

  function close(reason: unknown = undefined) {
    closed ??= reason instanceof MilkError ? reason : disconnected();
    port?.close();
    for (const id of pending.keys()) take(id)?.reject(closed);
  }

  function bind(channel: MessagePort) {
    if (closed || port) return false;
    port = channel;
    port.onmessage = receive;
    port.onmessageerror = close;
    port.addEventListener("close", close);
    for (const entry of pending.values()) entry.send();
    return true;
  }

  const request: Transport["request"] = (op, args, signal) =>
    new Promise((resolve, reject) => {
      if (closed) return reject(closed);
      if (pending.size >= maxPending) {
        return reject(new MilkError("BUSY", "Trop de demandes en cours. Réessayez."));
      }
      const id = String(++sequence);
      const deadline = performance.now() + timeoutMs;
      // postMessage snapshots immediately on a bound port. Give queued
      // calls the same semantics, including synchronous clone errors.
      if (!port) {
        try {
          args = structuredClone(args);
        } catch {
          return reject(
            new MilkError("SEND_FAILED", "Cannot send Milk request"),
          );
        }
      }
      // Only a read-only watch is cancellable. Never substitute cancellation
      // for a write receipt, even if the caller has left the view.
      const watch = op === "db.watch" ? signal : undefined;
      let sent = false;
      function cancel(error: MilkError) {
        const entry = take(id);
        if (!entry) return;
        entry.reject(error);
        if (sent && op === "db.watch") port?.postMessage({ type: "milk:unwatch", v: 1, id });
      }
      function abort() {
        cancel(new MilkError("CANCELLED", "Abonnement arrêté."));
      }
      function expire() {
        cancel(new MilkError("TIMEOUT", "Milk ne répond pas. Réessayez."));
      }
      const timer = setTimeout(expire, Math.ceil(deadline - performance.now()));
      function send() {
        // A connect event can run ahead of an overdue timer.
        if (performance.now() >= deadline) return expire();
        try {
          port?.postMessage({ id, op, args });
          sent = true;
        } catch {
          take(id)?.reject(
            new MilkError("SEND_FAILED", "Cannot send Milk request"),
          );
        }
      }
      pending.set(id, { resolve, reject, timer, send, cleanup: () => watch?.removeEventListener("abort", abort) });
      if (watch?.aborted) return abort();
      watch?.addEventListener("abort", abort, { once: true });
      if (port) send();
    });

  return { request, bind, close };
}

export function connectParent(frame: Window): Transport {
  const transport = createPortTransport();
  if (frame.parent === frame) {
    transport.close(new MilkError("NOT_EMBEDDED",
      "Open this app through Milk. Run milk dev and use the url it returns."));
    return transport;
  }
  function connect(event: MessageEvent<unknown>) {
    if (
      event.source !== frame.parent ||
      !isRecord(event.data) ||
      event.data["type"] !== "milk:connect" ||
      event.data["v"] !== 1 ||
      Object.keys(event.data).length !== 2 ||
      event.ports.length !== 1
    )
      return;
    const [port] = event.ports;
    if (port && transport.bind(port)) {
      frame.clearInterval(retry);
      frame.removeEventListener("message", connect);
    }
  }

  function ready() {
    frame.parent.postMessage({ type: "milk:ready", v: 1 }, "*");
  }
  frame.addEventListener("message", connect);
  const retry = frame.setInterval(ready, 500);
  ready();
  return transport;
}
