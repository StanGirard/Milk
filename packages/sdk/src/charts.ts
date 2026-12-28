import { parseTrend } from "../../core/src/trends.js";
import type { MilkClient } from "./client.js";
import { trendView, type Reading } from "./trend.js";

const tag = "milk-trend";

export function installCharts(client: MilkClient) {
  if (!globalThis.customElements || customElements.get(tag)) return;
  customElements.define(tag, class extends HTMLElement {
    static observedAttributes = ["table", "column", "label", "points", "format", "tone"];
    private observer?: IntersectionObserver;
    private generation = 0;
    private queued = false;

    connectedCallback() { this.draw(); }
    attributeChangedCallback() { if (this.isConnected) this.draw(); }
    disconnectedCallback() { this.generation++; this.observer?.disconnect(); }

    private draw() {
      if (this.queued) return;
      this.queued = true;
      queueMicrotask(() => {
        this.queued = false;
        if (!this.isConnected) return;
        this.observer?.disconnect();
        const generation = ++this.generation;
        const spec = parseTrend(Object.fromEntries(this.getAttributeNames().map(key => [key, this.getAttribute(key) ?? ""])));
        if (!spec) {
          (this.shadowRoot ?? this.attachShadow({ mode: "open" })).textContent = "Vérifiez les réglages du graphique.";
          return;
        }
        const { table, column, points } = spec;
        const view = trendView(this, spec, load);
        const host = this;
        async function load() {
          host.observer?.disconnect();
          if (host.generation !== generation || view.button.disabled) return;
          view.button.disabled = true;
          view.button.textContent = "Chargement…";
          try {
            const result = await client.from(table).select("created_at," + column)
              .order("created_at", { ascending: false }).range(0, points - 1);
            if (generation !== host.generation) return;
            if (result.error) {
              view.show([], result.error.code === "FORBIDDEN" ? "Ces mesures sont privées." : "Lecture impossible. Réessayez.");
              return;
            }
            const readings: Reading[] = [];
            for (const row of result.data) {
              const value = row[column], time = new Date(String(row.created_at));
              if (value == null) continue;
              if (typeof value !== "number" || !Number.isFinite(value) || !Number.isFinite(time.getTime())) {
                view.show([], "Vérifiez la colonne numérique du graphique.");
                return;
              }
              readings.push({ value, time });
            }
            view.show(readings.reverse());
          } finally {
            view.button.disabled = false;
            view.button.textContent = "Actualiser";
          }
        }
        if (!globalThis.IntersectionObserver) return void load();
        this.observer = new IntersectionObserver(entries => {
          if (entries.some(e => e.isIntersecting)) void load();
        }, { rootMargin: "240px" });
        this.observer.observe(this);
      });
    }
  });
}
