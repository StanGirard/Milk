export type QueryArgs = {
  table: string;
  action: "select" | "insert" | "update" | "delete";
  columns?: string;
  values?: object | object[];
  filters?: { column: string; value: unknown }[];
};

type Operations = {
  "auth.user": Record<string, never>;
  "db.query": QueryArgs;
  "connections.call": { alias: string; tool: string; input: object };
};

export interface Transport {
  request<K extends keyof Operations>(
    op: K,
    args: Operations[K],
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
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function invalidResponse() {
  return new MilkError("INVALID_RESPONSE", "Invalid response from Milk");
}

type Pending = {
  send: () => void;
  resolve: (value: unknown) => void;
  reject: (error: MilkError) => void;
  timer: ReturnType<typeof setTimeout>;
};

export function createPortTransport({
  timeoutMs = 30000,
  maxPending = 128,
} = {}) {
  let port: MessagePort | undefined;
  let closed = false;
  let sequence = 0;
  // The same limit and deadline apply while waiting for the parent.
  const pending = new Map<string, Pending>();

  function take(id: string) {
    const entry = pending.get(id);
    if (entry) {
      pending.delete(id);
      clearTimeout(entry.timer);
    }
    return entry;
  }

  function receive({ data }: MessageEvent<unknown>) {
    if (!isRecord(data) || typeof data.id !== "string") return;
    const entry = take(data.id);
    if (!entry) return;
    if (data.ok === true && Object.hasOwn(data, "data") && !("error" in data)) {
      entry.resolve(data.data);
    } else if (
      data.ok === false &&
      !("data" in data) &&
      isRecord(data.error) &&
      typeof data.error.code === "string" &&
      typeof data.error.message === "string"
    ) {
      entry.reject(new MilkError(data.error.code, data.error.message));
    } else {
      entry.reject(invalidResponse());
    }
  }

  function close() {
    closed = true;
    port?.close();
    for (const id of pending.keys()) {
      take(id)?.reject(new MilkError("DISCONNECTED", "Milk port closed"));
    }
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

  const request: Transport["request"] = (op, args) =>
    new Promise((resolve, reject) => {
      if (closed)
        return reject(new MilkError("DISCONNECTED", "Milk port closed"));
      if (pending.size >= maxPending) {
        return reject(new MilkError("BUSY", "Too many pending Milk requests"));
      }
      const id = String(++sequence);
      const timer = setTimeout(() => {
        take(id)?.reject(new MilkError("TIMEOUT", "Milk request timed out"));
      }, timeoutMs);
      function send() {
        try {
          port?.postMessage({ id, op, args });
        } catch {
          take(id)?.reject(
            new MilkError("SEND_FAILED", "Cannot send Milk request"),
          );
        }
      }
      pending.set(id, { resolve, reject, timer, send });
      if (port) send();
    });

  return { request, bind, close };
}

export function connectParent(frame: Window): Transport {
  const transport = createPortTransport();
  function connect(event: MessageEvent<unknown>) {
    if (
      frame.parent === frame ||
      event.source !== frame.parent ||
      !isRecord(event.data) ||
      event.data.type !== "milk:connect" ||
      event.data.v !== 1 ||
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
