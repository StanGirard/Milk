import { metricFormatter, type Indicator, type Trend } from "../../core/src/trends.js";
import { panel } from "./panel.js";

export type Reading = { value: number; time: Date; bucket?: number };

const measures = { latest: "Dernier relevé", sum: "Total", avg: "Moyenne", min: "Minimum", max: "Maximum", count: "Nombre" };
const numberChange = new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });

// The editor can also use this view without a data client.
export function trendView(host: HTMLElement, spec: Trend | Indicator, refresh?: () => void, lifetime?: AbortSignal) {
  const metric = !("points" in spec);
  const { root, find, status, button } = panel(host, spec.label, spec.tone, `
    p{display:flex;align-items:baseline;gap:6px 12px;flex-wrap:wrap;margin:10px 0 2px}
    strong{font-size:clamp(28px,4vw,44px);line-height:1.16;font-weight:650;letter-spacing:-.05em;font-variant-numeric:tabular-nums}
    .period{margin-top:5px;color:var(--dim);font-size:.92em}.change{margin-top:12px;color:var(--dim)}
    .change b{font-weight:600;background:var(--tint);color:var(--ink);border-radius:8px;padding:4px 8px}
    [data-stale]{color:var(--milk-stale,light-dark(#954715,#ffb780))}
    article svg{display:block;width:100%;height:var(--milk-plot-height,135px);overflow:visible;margin:16px 0 6px}
    .plot{position:relative}.marker{position:absolute;inset-block:0;width:1px;background:var(--ink);pointer-events:none}
    .marker:after{content:"";position:absolute;top:var(--y);left:50%;transform:translate(-50%,-50%);width:9px;height:9px;
      border-radius:50%;background:var(--ink);box-shadow:0 0 0 3px var(--bg)}
    footer{margin:0}summary{cursor:pointer;min-height:36px;padding:12px 0 0;color:var(--ink);font-size:.92em}
    td:last-child,th:last-child{text-align:right}.readings{max-height:225px;overflow:auto}
  `, `
    <div part="period" class="period"></div>
    <p><strong part="value">—</strong><time part="timestamp"></time></p>
    <p part="comparison" class="change" hidden><b></b><small></small></p>
    <article hidden>
      <div class="plot" part="plot">
        <svg viewBox="0 0 400 130" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id="wash" x1="0" x2="0" y1="0" y2="1">
            <stop stop-color="var(--ink)" stop-opacity=".21"/><stop offset="1" stop-color="var(--ink)" stop-opacity=".02"/>
          </linearGradient></defs>
          <path d="M0 10H400M0 65H400M0 120H400" stroke="var(--line)" stroke-dasharray="3,4"/>
          <g></g>
        </svg><i class="marker" hidden></i>
      </div>
      <footer><span></span><span></span></footer>
    </article>
    <details hidden><summary part="action"></summary><div class="readings" tabindex="0"><table aria-label="Valeurs du graphique">
      <thead><tr><th>Date et heure</th><th>Valeur</th></tr></thead><tbody></tbody>
    </table></div></details>
  `, refresh);
  const number = metricFormatter(spec.format);
  const date = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", ...(spec.days && { timeZone: "UTC" }) });
  const stamp = (d: Date) => date.format(d) + (spec.days ? " UTC" : "");
  const period = spec.days ? spec.days + " jours · UTC" : "";
  find(".period").textContent = spec.operation ? measures[spec.operation] + (period ? (metric ? " · " : " par jour · ") + period : "") : "";
  const time = find<HTMLTimeElement>("time"), value = find("strong"), marker = find(".marker");
  const plot = find(".plot"), change = find(".change");
  let shown: Date | undefined;
  let expiry: ReturnType<typeof setTimeout>;
  function updateTime() {
    clearTimeout(expiry);
    const remaining = shown && spec.freshness ? shown.getTime() + spec.freshness * 60000 - Date.now() : undefined;
    const stale = remaining !== undefined && remaining <= 0;
    time.textContent = shown ? stamp(shown) + (stale ? " · Données anciennes" : "") : "";
    time.toggleAttribute("data-stale", stale);
    if (plot.role === "slider") plot.setAttribute("aria-valuetext", value.textContent + " · " + time.textContent);
    // Recheck long thresholds in chunks. Never redraw a cached series here:
    // the selected point, source or viewer's access may have changed.
    if (lifetime && !lifetime.aborted && remaining !== undefined && remaining > 0) {
      expiry = setTimeout(updateTime, Math.min(remaining, 2147483647));
    }
  }
  if (spec.freshness && lifetime) {
    document.addEventListener("visibilitychange", updateTime, { signal: lifetime });
    lifetime.addEventListener("abort", () => clearTimeout(expiry), { once: true });
  }
  function display(reading?: Reading) {
    value.textContent = reading ? number(reading.value) : "—";
    shown = reading?.time;
    if (shown) time.dateTime = shown.toISOString();
    else time.removeAttribute("datetime");
    updateTime();
  }
  function show(readings: Reading[], message = "") {
    const first = readings[0], last = metric ? readings.find(p => p.bucket === 0) : readings.at(-1);
    // A hidden plot must not retain values or the size of a previous series.
    for (const attr of ["role", "tabindex", "aria-label", "aria-valuemin", "aria-valuemax", "aria-valuenow", "aria-valuetext"]) {
      plot.removeAttribute(attr);
    }
    marker.removeAttribute("style");
    find("summary").textContent = "";
    display(last);
    const emptyCount = !last && metric && spec.operation === "count" && !spec.job && !message;
    if (emptyCount) value.textContent = "0";
    const empty = spec.job ? (spec.days ? "Aucun relevé sur cette période." : "Aucun relevé pour cette source.") : "Aucune mesure disponible.";
    status.textContent = message || (last || emptyCount ? "" : empty);
    const body = find<HTMLTableSectionElement>("tbody");
    const paths = find<SVGGElement>("g");
    body.replaceChildren();
    paths.replaceChildren();
    plot.onpointermove = plot.onpointerleave = plot.onkeydown = plot.onblur = null;
    marker.hidden = change.hidden = find("article").hidden = find("details").hidden = true;
    find("b").textContent = find("small").textContent = "";
    root.querySelectorAll("footer span").forEach(s => { s.textContent = ""; });
    if (!last) return;
    if (metric) {
      if (!spec.compare) return;
      const previous = readings.find(p => p.bucket === 1);
      const ratio = previous && (last.value - previous.value) / Math.abs(previous.value);
      const available = ratio !== undefined && Number.isFinite(ratio);
      change.hidden = false;
      find("b").hidden = !available;
      find("b").textContent = available ? numberChange.format(ratio) : "";
      find("small").textContent = previous ? "contre " + number(previous.value) +
        (spec.days ? " les " + spec.days + " jours précédents" : " au relevé précédent") : "Aucune valeur précédente";
      return;
    }
    find("details").hidden = false;
    find("summary").textContent = readings.length === 1 ? "Voir la mesure" : "Voir les " + readings.length + " mesures";
    for (const point of readings) {
      const row = body.insertRow(0);
      row.setAttribute("part", "row");
      row.insertCell().textContent = stamp(point.time);
      row.insertCell().textContent = number(point.value);
    }
    if (readings.length < 2) return;
    find("article").hidden = false;
    // Keep absent UTC dates empty. Never join disjoint samples or invent a zero.
    const scale = Math.max(...readings.map(p => Math.abs(p.value))) || 1;
    const values = readings.map(p => p.value / scale);
    const min = Math.min(...values), span = Math.max(...values) - min;
    const pts = readings.map(({ bucket }, i) => ({
      x: spec.days && bucket !== undefined ? 1 - bucket / (spec.days - 1) : i / (values.length - 1),
      y: span ? 120 - (values[i] - min) / span * 110 : 65,
    }));
    const segments: typeof pts[] = [];
    pts.forEach((point, i) => {
      if (!i || (spec.days && readings[i - 1].bucket !== readings[i].bucket! + 1)) segments.push([]);
      segments.at(-1)!.push(point);
    });
    for (const segment of segments) {
      const points = segment.map(p => (400 * p.x).toFixed(2) + "," + p.y.toFixed(2)).join(" ");
      const shape = (name: "polygon" | "polyline", attrs: Record<string, string>) => {
        const node = document.createElementNS("http://www.w3.org/2000/svg", name);
        for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
        paths.append(node);
      };
      if (segment.length > 1) shape("polygon", { fill: "url(#wash)",
        points: (400 * segment[0].x) + ",130 " + points + " " + (400 * segment.at(-1)!.x) + ",130" });
      shape("polyline", { fill: "none", stroke: "var(--ink)", "stroke-width": segment.length > 1 ? "2.7" : "6",
        points: segment.length > 1 ? points : points + " " + points, "stroke-linecap": "round",
        "stroke-linejoin": "round", "vector-effect": "non-scaling-stroke" });
    }
    const labels = root.querySelectorAll("footer span");
    const day = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });
    const today = last.time.getTime() + (last.bucket ?? 0) * 86400000;
    labels[0].textContent = spec.days ? day.format(today - (spec.days - 1) * 86400000) : stamp(first.time);
    labels[1].textContent = spec.days ? day.format(today) : stamp(last.time);
    let at = readings.length - 1;
    plot.tabIndex = 0;
    plot.role = "slider";
    plot.setAttribute("aria-label", "Explorer les mesures de " + spec.label);
    plot.setAttribute("aria-valuemin", "1");
    plot.setAttribute("aria-valuemax", String(readings.length));
    function select(i: number, active = true) {
      at = i;
      marker.hidden = !active;
      marker.style.left = pts[i].x * 100 + "%";
      marker.style.setProperty("--y", pts[i].y / 1.3 + "%");
      display(readings[i]);
      plot.setAttribute("aria-valuenow", String(i + 1));
    }
    select(at, false);
    plot.onpointermove = event => {
      const bounds = plot.getBoundingClientRect(), x = (event.clientX - bounds.left) / bounds.width;
      const nearest = pts.reduce((best, p, i) => Math.abs(p.x - x) < Math.abs(pts[best].x - x) ? i : best, 0);
      if (nearest !== at || marker.hidden) select(nearest);
    };
    plot.onkeydown = event => {
      const last = readings.length - 1;
      const options: Record<string, number> = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, Home: 0, End: last };
      if (!Object.hasOwn(options, event.key)) return;
      event.preventDefault();
      select(Math.max(0, Math.min(last, options[event.key])));
    };
    plot.onblur = plot.onpointerleave = () => select(readings.length - 1, false);
  }
  return { button, show };
}
