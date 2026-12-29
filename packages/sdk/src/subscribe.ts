import { invalidResponse, isRecord, MilkError, type Transport } from "./transport.js";

const refreshInterval = 15_000;

// Subscribe before the first read to avoid a lost update between the read and
// the subscription. Handlers never overlap. Reconcile on long-poll expiry
// too, in case the change notice after a committed write was lost.
export function subscribe(transport: Transport, table: string, refresh: () => void | Promise<void>,
  onError?: (error: unknown) => void) {
  let stopped = false;
  let active = false;
  let pending: AbortController | undefined;
  let refreshed = -Infinity;
  let timer: ReturnType<typeof setTimeout>;
  let cursor: string | undefined;
  let retry = 500;
  const page = typeof document === "undefined" ? undefined : document;
  function stop() {
    stopped = true;
    pending?.abort();
    clearTimeout(timer);
    page?.removeEventListener("visibilitychange", resume);
  }
  function resume() {
    if (page?.hidden) {
      refreshed = -Infinity;
      pending?.abort();
      return;
    }
    if (active || stopped) return;
    clearTimeout(timer);
    void poll();
  }
  async function poll() {
    if (stopped || page?.hidden || active) return;
    active = true;
    let delay = 100;
    const controller = new AbortController();
    pending = controller;
    try {
      let next = cursor;
      try {
        const reading = await transport.request("db.watch", { table, cursor }, controller.signal);
        if (!isRecord(reading) || typeof reading.cursor !== "string" || !reading.cursor) throw invalidResponse();
        if (reading.snapshot === true) {
          // A read-only catalog frame displays one state, with no pending watch.
          if (!stopped && !controller.signal.aborted) await refresh();
          stop();
          return;
        }
        next = reading.cursor;
      } catch (reason) {
        // A busy public site can still serve scoped reads. Keep the last
        // cursor and try to resume notifications at the next refresh.
        if (!(reason instanceof MilkError && reason.code === "PUBLIC_WATCH_LIMIT")) throw reason;
        delay = refreshInterval;
      }
      if (stopped || controller.signal.aborted) return;
      if ((next !== cursor || performance.now() - refreshed >= refreshInterval) && !page?.hidden) {
        await refresh();
        cursor = next;
        refreshed = performance.now();
      }
      retry = 500;
    } catch (reason) {
      if (stopped || controller.signal.aborted) return;
      if (reason instanceof MilkError && ["INVALID_DATA", "FORBIDDEN", "INVALID_REQUEST", "INVALID_RESPONSE",
        "DISCONNECTED", "STALE_REVISION"].includes(reason.code)) stop();
      delay = retry;
      retry = Math.min(30000, retry * 2);
      if (onError) {
        try { onError(reason); } catch { stop(); }
      } else console.warn("[milk] Subscription failed on " + table);
    } finally {
      pending = undefined;
      active = false;
      if (!stopped && !page?.hidden) timer = setTimeout(resume, delay);
    }
  }
  page?.addEventListener("visibilitychange", resume);
  queueMicrotask(resume);
  return stop;
}
