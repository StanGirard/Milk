import { metricFormatter, tones, type Trend } from "../../core/src/trends.js";

export type Reading = { value: number; time: Date };

// The editor paints this same view with example values. It gets neither a
// client nor an application's scripts. All labels and readings are plain text.
export function trendView(host: HTMLElement, spec: Trend, refresh?: () => void) {
  const panel = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  panel.innerHTML = `<style>
    :host{display:block;min-width:0;margin:20px 0;grid-column:1/-1;color-scheme:light}
    section{font:500 14px/1.45 system-ui,sans-serif;color:#14264b;text-align:left;background:#fff;
      padding:clamp(16px,3vw,26px);border:1px solid #d5deed;border-radius:18px;overflow-wrap:anywhere}
    header,footer,p{display:flex;align-items:center;justify-content:space-between;gap:6px 14px;flex-wrap:wrap;margin:0}
    h2{flex:1 1 130px;font:700 19px/1.3 system-ui,sans-serif;letter-spacing:-.03em;margin:0}
    button{min-height:42px;border-radius:10px;font:600 14px system-ui,sans-serif;color:var(--ink);
      background:white;cursor:pointer;border:1px solid #b5c3de;padding:8px 13px}
    button:hover{background:#f2f6ff}button:disabled{opacity:.65;cursor:default}
    :focus-visible{outline:3px solid var(--ink);outline-offset:3px}
    p{margin:8px 0 2px;justify-content:flex-start;align-items:baseline}
    strong{font-size:clamp(28px,4vw,44px);line-height:1.2;letter-spacing:-.045em;font-variant-numeric:tabular-nums}
    span,time,footer,summary{color:#4b617c}svg{display:block;width:100%;height:130px;overflow:visible;margin:12px 0 6px}
    [hidden]{display:none}footer{font-size:13px}summary{cursor:pointer;min-height:32px;padding-top:12px;color:var(--ink)}
    table{width:100%;border-collapse:collapse;font:inherit;font-variant-numeric:tabular-nums}
    td,th{border-top:1px solid #e4e9f1;padding:7px 0}td:last-child,th:last-child{text-align:right}
    div{max-height:225px;overflow:auto}output{color:var(--ink)}
  </style>
  <section aria-labelledby="heading">
    <header><h2 id="heading"></h2><button type="button">Actualiser</button></header>
    <p><strong>—</strong><time></time></p>
    <output role="status"></output>
    <article hidden>
      <svg viewBox="0 0 400 130" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="wash" x1="0" x2="0" y1="0" y2="1">
          <stop stop-color="var(--ink)" stop-opacity=".21"/><stop offset="1" stop-color="var(--ink)" stop-opacity=".02"/>
        </linearGradient></defs>
        <path d="M0 10H400M0 65H400M0 120H400" stroke="#e0e7f2" stroke-dasharray="3,4"/>
        <polygon fill="url(#wash)"/>
        <polyline stroke="var(--ink)" fill="none" stroke-width="2.7" stroke-linecap="round"
          stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      </svg>
      <footer><span></span><span></span></footer>
    </article>
    <details hidden><summary></summary><div tabindex="0"><table aria-label="Valeurs du graphique">
      <thead><tr><th>Date et heure</th><th>Valeur</th></tr></thead><tbody></tbody>
    </table></div></details>
  </section>`;
  const find = <K extends keyof HTMLElementTagNameMap>(tag: K) => panel.querySelector(tag)!;
  const number = metricFormatter(spec.format);
  const date = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" });
  const button = find("button");
  find("section").style.setProperty("--ink", tones[spec.tone]);
  find("h2").textContent = spec.label;
  button.hidden = !refresh;
  button.onclick = refresh ?? null;
  function show(readings: Reading[], status = "") {
    const first = readings[0], last = readings.at(-1);
    find("strong").textContent = last ? number(last.value) : "—";
    find("time").textContent = last ? date.format(last.time) : "";
    find("output").textContent = status || (last ? "" : "Aucune mesure disponible.");
    find("article").hidden = readings.length < 2;
    find("details").hidden = !last;
    const body = find("tbody");
    body.replaceChildren();
    if (!last) return;
    find("summary").textContent = readings.length === 1 ? "Voir la mesure" : "Voir les " + readings.length + " mesures";
    for (const point of readings) {
      const row = body.insertRow(0);
      row.insertCell().textContent = date.format(point.time);
      row.insertCell().textContent = number(point.value);
    }
    if (readings.length < 2) return;
    // Scale before subtracting so even opposite large finite values stay finite.
    const scale = Math.max(...readings.map(p => Math.abs(p.value))) || 1;
    const values = readings.map(p => p.value / scale);
    const min = Math.min(...values), span = Math.max(...values) - min;
    const points = values.map((value, i) => (400 * i / (values.length - 1)).toFixed(2) + "," +
      (span ? 120 - (value - min) / span * 110 : 65).toFixed(2)).join(" ");
    panel.querySelector("polyline")!.setAttribute("points", points);
    panel.querySelector("polygon")!.setAttribute("points", "0,130 " + points + " 400,130");
    const labels = panel.querySelectorAll("footer span");
    labels[0].textContent = date.format(first.time);
    labels[1].textContent = date.format(last.time);
  }
  return { button, show };
}
