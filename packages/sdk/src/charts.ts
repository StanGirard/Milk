import { parseDocuments, parseGrid, parseMetric, parseTrend, type Indicator, type Trend } from "../../core/src/trends.js";
import type { MilkClient } from "./client.js";
import { documentView } from "./documents.js";
import { gridView } from "./grid.js";
import type { Block } from "./panel.js";
import { invalidResponse, isRecord, type Transport } from "./transport.js";
import { trendView, type Reading } from "./trend.js";

function measurement(host: HTMLElement, spec: Indicator | Trend, client: MilkClient, transport: Transport,
  reload: () => void, lifetime: AbortSignal): Block {
  const view = trendView(host, spec, reload, lifetime);
  const { column, table, job, days } = spec;
  const metric = !("points" in spec);
  const limit = metric ? (spec.compare ? 2 : 1) : days ?? spec.points;
  async function load(signal: AbortSignal) {
    const readings: Reading[] = [];
    let rows: unknown;
    // Keep the original paged read for plain trends. Job-bound points use
    // the same report-only scope and non-null selection as the headline.
    const series = metric || !!days || !!job;
    if (series) {
      rows = await transport.request("db.query", { action: "series", table, series: {
        mode: metric ? "metric" : days ? "daily" : "points", operation: spec.operation ?? "latest",
        ...(column && { column }), ...(job && { job }), ...(days && { days }),
        ...(!metric && !days && { points: spec.points }), ...(metric && spec.compare && { compare: true }),
      } }, signal);
    } else {
      const result = await client.from(table).select("created_at," + column)
        .order("created_at", { ascending: false }).range(0, limit - 1);
      if (result.error) throw result.error;
      rows = result.data;
    }
    if (signal.aborted) return;
    if (!Array.isArray(rows) || rows.length > limit) throw invalidResponse();
    for (const row of rows) {
      if (!isRecord(row) || typeof row.created_at !== "string") throw invalidResponse();
      const bucket = series ? row.bucket : undefined;
      const value = series ? row.value : row[spec.column];
      const time = new Date(row.created_at);
      if (value === null && !series) continue;
      if (typeof value !== "number" || !Number.isFinite(value) || !Number.isFinite(time.getTime()) ||
          (series && (typeof bucket !== "number" || !Number.isInteger(bucket) || bucket < 0 || bucket >= limit))) throw invalidResponse();
      readings.push({ value, time, ...(typeof bucket === "number" && { bucket }) });
    }
    if (!metric && !days) readings.reverse();
    view.show(readings);
  }
  return { button: view.button, load, clear: message => view.show([], message) };
}

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "";
}

// All live components reading a table share one watch per player. Manual
// readers also need to clear their values when another reader loses access.
function tableReaders(client: MilkClient) {
  type Listener = { live?: boolean; reload(): Promise<void>; fail(error: unknown): void };
  type Feed = { listeners: Set<Listener>; ready: boolean; stop?: () => void };
  const shared = new Map<string, Feed>();
  const denied = new Set(["FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND", "NO_DATABASE", "STALE_REVISION", "DISCONNECTED"]);
  function invalidate(table: string | undefined, error: unknown, watch = false) {
    const feed = table && shared.get(table);
    const code = errorCode(error);
    // A watch names only the table. On a query, INVALID_DATA can concern
    // just one component's projection, leaving other columns readable.
    if (!feed || !(denied.has(code) || (watch && code === "INVALID_DATA"))) return false;
    for (const listener of feed.listeners) listener.fail(error);
    return true;
  }
  function connect(table: string, listener: Listener, signal: AbortSignal) {
    const feed: Feed = shared.get(table) ?? { listeners: new Set(), ready: false };
    shared.set(table, feed);
    feed.listeners.add(listener);
    // Components mounted together all get their first read from the baseline.
    if (listener.live && !feed.stop) {
      feed.stop = client.from(table).subscribe(async () => {
        feed.ready = true;
        await Promise.all([...feed.listeners].filter(l => l.live).map(l => l.reload()));
      }, error => {
        feed.ready = true;
        if (invalidate(table, error, true)) return;
        for (const l of feed.listeners) if (l.live) l.fail(error);
      });
    } else if (!listener.live || feed.ready) void listener.reload();
    signal.addEventListener("abort", () => {
      feed.listeners.delete(listener);
      if (!feed.listeners.size) shared.delete(table);
      if (feed.stop && ![...feed.listeners].some(l => l.live)) {
        feed.stop();
        feed.stop = undefined;
        feed.ready = false;
      }
    }, { once: true });
  }
  return { connect, invalidate };
}

export function installCharts(client: MilkClient, transport: Transport) {
  if (!globalThis.customElements) return;
  const readers = tableReaders(client);
  for (const tag of ["milk-trend", "milk-metric", "milk-table", "milk-documents"]) {
    if (customElements.get(tag)) continue;
    customElements.define(tag, class extends HTMLElement {
      static observedAttributes = ["table", "column", "label", "points", "format", "tone", "operation", "period",
        "compare", "freshness", "stale-after", "job", "columns", "labels", "page-size", "detail", "row-action", "live", "visibility", "upload", "selectable"];
      private lifetime?: AbortController;
      private queued = false;
      connectedCallback() { this.draw(); }
      attributeChangedCallback() { if (this.isConnected) this.draw(); }
      disconnectedCallback() { this.lifetime?.abort(); }

      private draw() {
        this.lifetime?.abort();
        if (this.queued) return;
        this.queued = true;
        queueMicrotask(() => {
          this.queued = false;
          if (!this.isConnected) return;
          const lifetime = (this.lifetime = new AbortController()).signal;
          const attrs = Object.fromEntries(this.getAttributeNames().map(key => [key, this.getAttribute(key) ?? ""]));
          const spec = tag === "milk-table" ? parseGrid(attrs) : tag === "milk-documents" ? parseDocuments(attrs) :
            tag === "milk-trend" ? parseTrend(attrs) : parseMetric(attrs);
          if (!spec) {
            (this.shadowRoot ?? this.attachShadow({ mode: "open" })).textContent = "Vérifiez les réglages du bloc " + tag + ".";
            return;
          }
          let observer: IntersectionObserver | undefined, current: AbortController | undefined;
          const block = "columns" in spec ? gridView(this, spec, client, transport, reload, lifetime) :
            "visibility" in spec ? documentView(this, spec, client, reload, lifetime) :
              measurement(this, spec, client, transport, reload, lifetime);
          const { button } = block;
          const table = "table" in spec ? spec.table : undefined;
          const section = button.closest("section")!;
          const status = section.querySelector("output")!;
          lifetime.addEventListener("abort", () => { observer?.disconnect(); current?.abort(); }, { once: true });
          function busy(value: boolean) {
            button.disabled = value;
            section.setAttribute("aria-busy", String(value));
            button.querySelector("span")!.textContent = value ? "Chargement…" : "Actualiser";
          }
          function fail(error: unknown) {
            current?.abort();
            busy(false);
            status.toggleAttribute("data-error", true);
            const code = errorCode(error);
            block.clear(code === "FORBIDDEN" ? "Ces données sont privées." :
              code === "INVALID_DATA" ? "Table ou colonnes indisponibles. Vérifiez le schéma et les accès." :
                code === "STALE_REVISION" ? "Une autre version est en ligne. Rouvrez l’application." : "Lecture impossible. Réessayez.");
          }
          async function reload() {
            if (lifetime.aborted) return;
            current?.abort();
            const { signal } = current = new AbortController();
            busy(true);
            status.removeAttribute("data-error");
            try { await block.load(signal); }
            catch (reason) {
              if (!signal.aborted && !readers.invalidate(table, reason)) fail(reason);
            }
            finally { if (!signal.aborted) busy(false); }
          }
          const start = () => {
            if (lifetime.aborted) return;
            observer?.disconnect();
            if ("table" in spec) readers.connect(spec.table, { reload, fail, live: spec.live }, lifetime);
            else void reload();
          };
          if (!globalThis.IntersectionObserver) return start();
          observer = new IntersectionObserver(entries => {
            if (entries.some(e => e.isIntersecting)) start();
          }, { rootMargin: "240px" });
          observer.observe(this);
        });
      }
    });
  }
}
