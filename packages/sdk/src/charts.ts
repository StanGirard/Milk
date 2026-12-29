import { parseDocuments, parseGrid, parseMetric, parseTrend, type Indicator, type Trend } from "../../core/src/trends.js";
import type { MilkClient } from "./client.js";
import { documentView } from "./documents.js";
import { gridView } from "./grid.js";
import type { Block } from "./panel.js";
import { invalidResponse, isRecord, type Transport } from "./transport.js";
import { trendView, type Reading } from "./trend.js";

function measurement(host: HTMLElement, spec: Indicator | Trend, client: MilkClient, transport: Transport, reload: () => void): Block {
  const view = trendView(host, spec, reload);
  let expiry: ReturnType<typeof setTimeout>;
  const clear = (message: string) => { clearTimeout(expiry); view.show([], message); };
  async function load(signal: AbortSignal) {
    const { column, table } = spec;
    const metric = !("points" in spec);
    const readings: Reading[] = [];
    let rows: unknown;
    if (metric || spec.days) {
      rows = await transport.request("db.query", { action: "series", table, series: {
        mode: metric ? "metric" : "daily", operation: spec.operation ?? "latest",
        ...(column && { column }), ...(spec.days && { days: spec.days }), ...(metric && spec.compare && { compare: true }),
      } }, signal);
    } else {
      const result = await client.from(table).select("created_at," + column)
        .order("created_at", { ascending: false }).range(0, spec.points - 1);
      if (result.error) throw result.error;
      rows = result.data.slice().reverse();
    }
    if (signal.aborted) return;
    if (!Array.isArray(rows) || rows.length > (metric ? 2 : spec.days ?? spec.points)) throw invalidResponse();
    for (const row of rows) {
      if (!isRecord(row)) throw invalidResponse();
      const bucket = metric || spec.days ? row.bucket : undefined;
      const value = metric || spec.days ? row.value : row[spec.column];
      const time = new Date(String(row.created_at));
      if (value === null && !metric && !spec.days) continue;
      if (typeof value !== "number" || !Number.isFinite(value) || !Number.isFinite(time.getTime()) ||
          ((metric || spec.days) && (typeof bucket !== "number" || !Number.isInteger(bucket) || bucket < 0 ||
            bucket >= (metric ? 2 : spec.days!)))) throw invalidResponse();
      readings.push({ value, time, ...(typeof bucket === "number" && { bucket }) });
    }
    view.show(readings);
    const last = spec.days || metric ? readings.find(p => p.bucket === 0) ?? (!metric && readings.at(-1)) : readings.at(-1);
    if (last && spec.freshness) {
      const delay = last.time.getTime() + spec.freshness * 60000 - Date.now() + 1;
      if (delay > 0 && delay < 2147483647) {
        expiry = setTimeout(() => view.show(readings), delay);
        signal.addEventListener("abort", () => clearTimeout(expiry), { once: true });
      }
    }
  }
  return { button: view.button, load, clear };
}

// All live components reading a table share one watch per player.
function watchers(client: MilkClient) {
  type Listener = { reload(): Promise<void>; fail(error: unknown): void };
  const shared = new Map<string, { listeners: Set<Listener>; stop(): void }>();
  return (table: string, listener: Listener, signal: AbortSignal) => {
    let feed = shared.get(table);
    if (!feed) {
      const listeners = new Set<Listener>();
      const stop = client.from(table).subscribe(async () => {
        await Promise.all([...listeners].map(l => l.reload()));
      }, error => { for (const l of listeners) l.fail(error); });
      feed = { listeners, stop };
      shared.set(table, feed);
    } else void listener.reload();
    feed.listeners.add(listener);
    signal.addEventListener("abort", () => {
      feed.listeners.delete(listener);
      if (!feed.listeners.size) { feed.stop(); shared.delete(table); }
    }, { once: true });
  };
}

export function installCharts(client: MilkClient, transport: Transport) {
  if (!globalThis.customElements) return;
  const watch = watchers(client);
  for (const tag of ["milk-trend", "milk-metric", "milk-table", "milk-documents"]) {
    if (customElements.get(tag)) continue;
    customElements.define(tag, class extends HTMLElement {
      static observedAttributes = ["table", "column", "label", "points", "format", "tone", "operation", "period",
        "compare", "freshness", "columns", "labels", "page-size", "detail", "row-action", "live", "visibility", "upload", "selectable"];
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
              measurement(this, spec, client, transport, reload);
          const { button } = block;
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
            const code = error && typeof error === "object" && "code" in error ? error.code : "";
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
            catch (reason) { if (!signal.aborted) fail(reason); }
            finally { if (!signal.aborted) busy(false); }
          }
          const start = () => {
            if (lifetime.aborted) return;
            observer?.disconnect();
            if ("live" in spec && spec.live) watch(spec.table, { reload, fail }, lifetime);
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
