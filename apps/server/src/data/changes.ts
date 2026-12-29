import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { DatabaseSchema } from "../../../../packages/core/src/index.js";
import { DataError, invalid } from "./validation.js";

type Resolved = { schema: DatabaseSchema; profile: string; actorId: string; visitor?: boolean };
export function topic({ schema, profile, actorId }: Resolved, table: string) {
  if (!Object.hasOwn(schema.tables, table)) invalid();
  const personal = schema.tables[table].visibility === "personal";
  return createHash("sha256").update(JSON.stringify([profile, table, personal ? actorId : null])).digest("hex");
}

export async function changed(db: Pick<PoolClient, "query">, scope: Resolved, table: string) {
  const key = topic(scope, table);
  const { rows } = await db.query<{ cursor: string }>(`insert into milk.table_changes(topic,schema_name)
    values ($1,$2) on conflict(topic) do update set cursor=excluded.cursor returning cursor`, [key, scope.profile]);
  return { key, cursor: rows[0].cursor };
}

type Listener = { cursor: string; finish(cursor: string): void };
const saturated = (visitor?: boolean) =>
  new DataError(429, visitor ? "PUBLIC_WATCH_LIMIT" : "WATCH_LIMIT", "Too many active subscriptions");

// The common case (a write on this replica) wakes clients immediately.
// One indexed batch per second across all active topics catches changes
// made by another replica or the scheduler. No pool connection waits for HTTP.
export function changeFeed(pool: Pool) {
  const topics = new Map<string, Set<Listener>>();
  const subscriptions = new Map<string, number>();
  let total = 0;
  let timer: NodeJS.Timeout | undefined;
  let closed = false;
  function notify({ key, cursor }: { key: string; cursor: string }) {
    for (const listener of topics.get(key) ?? []) if (listener.cursor !== cursor) listener.finish(cursor);
  }
  async function poll() {
    try {
      const keys = [...topics.keys()];
      const { rows } = await pool.query<{ topic: string; cursor: string }>(
        "select topic,cursor from milk.table_changes where topic=any($1::text[])", [keys]);
      for (const item of rows) notify({ key: item.topic, cursor: item.cursor });
    } catch {
      // A transient failure leaves the previous cursor usable on reconnect.
    } finally {
      timer = !closed && total ? setTimeout(poll, 1000) : undefined;
    }
  }
  async function watch(scope: Resolved, table: string, cursor: string | undefined, signal: AbortSignal) {
    const key = topic(scope, table);
    // Visitors all have actor ID "public". Charge idle waits to the site's
    // live database profile instead, without changing who receives updates.
    const bucket = scope.visitor ? "site:" + scope.profile : "actor:" + scope.actorId;
    if (closed || total >= 4000 || (subscriptions.get(bucket) ?? 0) >= 32) throw saturated(scope.visitor);
    const { rows } = await pool.query<{ cursor: string }>("select cursor from milk.table_changes where topic=$1", [key]);
    const current = rows[0]?.cursor ?? "0";
    if (cursor !== current || signal.aborted || closed) return { cursor: current };
    const count = subscriptions.get(bucket) ?? 0;
    if (total >= 4000 || count >= 32) throw saturated(scope.visitor);
    return new Promise<{ cursor: string }>(resolve => {
      const group = topics.get(key) ?? new Set<Listener>();
      function done() { listener.finish(current); }
      const listener: Listener = { cursor, finish(next) {
        clearTimeout(timeout);
        signal.removeEventListener("abort", done);
        if (!group.delete(listener)) return;
        if (!group.size) topics.delete(key);
        total--;
        const active = subscriptions.get(bucket)! - 1;
        if (active) subscriptions.set(bucket, active);
        else subscriptions.delete(bucket);
        resolve({ cursor: next });
      } };
      const timeout = setTimeout(done, 18000);
      group.add(listener);
      topics.set(key, group);
      subscriptions.set(bucket, count + 1);
      total++;
      signal.addEventListener("abort", done, { once: true });
      timer ??= setTimeout(poll, 1000);
    });
  }
  return {
    watch, notify,
    close() {
      closed = true;
      clearTimeout(timer);
      for (const group of topics.values()) for (const listener of group) listener.finish(listener.cursor);
    },
  };
}
