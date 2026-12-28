import { invalidResponse, isRecord, MilkError, type Transport } from "./transport.js";

// Subscribe before the first read to avoid a lost update between the read and
// the subscription. Handlers never overlap. A changed cursor calls back once.
export function subscribe(transport: Transport, table: string, refresh: () => void | Promise<void>,
  onError?: (error: unknown) => void) {
  let stopped = false;
  let active = false;
  let timer: ReturnType<typeof setTimeout>;
  let cursor: string | undefined;
  let retry = 500;
  const page = typeof document === "undefined" ? undefined : document;
  function stop() {
    stopped = true;
    clearTimeout(timer);
    page?.removeEventListener("visibilitychange", resume);
  }
  function resume() {
    if (page?.hidden || active || stopped) return;
    clearTimeout(timer);
    void poll();
  }
  async function poll() {
    if (stopped || page?.hidden || active) return;
    active = true;
    let delay = 100;
    try {
      const reading = await transport.request("db.watch", { table, cursor });
      if (stopped) return;
      if (!isRecord(reading) || typeof reading.cursor !== "string" || !reading.cursor) throw invalidResponse();
      if (reading.cursor !== cursor && !page?.hidden) {
        await refresh();
        cursor = reading.cursor;
      }
      retry = 500;
    } catch (reason) {
      if (stopped) return;
      if (reason instanceof MilkError && ["INVALID_DATA", "FORBIDDEN", "INVALID_REQUEST", "INVALID_RESPONSE",
        "DISCONNECTED", "STALE_REVISION"].includes(reason.code)) stop();
      delay = retry;
      retry = Math.min(30000, retry * 2);
      if (onError) {
        try { onError(reason); } catch { stop(); }
      } else console.warn("[milk] Subscription failed on " + table);
    } finally {
      active = false;
      if (!stopped && !page?.hidden) timer = setTimeout(resume, delay);
    }
  }
  page?.addEventListener("visibilitychange", resume);
  resume();
  return stop;
}
