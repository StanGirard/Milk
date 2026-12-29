import type { Grid } from "../../core/src/trends.js";
import type { MilkClient } from "./client.js";
import { element, panel, type Block } from "./panel.js";
import { invalidResponse, isRecord, type Transport } from "./transport.js";

function display(value: unknown, key: string) {
  if (value == null) return "—";
  if (typeof value === "boolean") return value ? "Oui" : "Non";
  if (typeof value === "number") return value.toLocaleString("fr-FR", { maximumFractionDigits: 8 });
  if (typeof value !== "string") throw invalidResponse();
  if (key === "created_at" && Number.isFinite(Date.parse(value))) return new Date(value).toLocaleString("fr-FR");
  return value;
}

export function gridView(host: HTMLElement, spec: Grid, client: MilkClient, transport: Transport,
  refresh: () => void, lifetime: AbortSignal): Block {
  const { button, find, status } = panel(host, spec.label, spec.tone, `
    .tools{margin:16px 0;gap:8px}.tools input{flex:1 1 11em;min-width:0}.tools select{flex:0 1 auto}
    .scroll{overflow:auto;max-height:var(--milk-table-height,60vh);scroll-padding-top:50px;container-type:inline-size}
    th,td{padding:10px 12px;min-width:7em;max-width:28em}th{position:sticky;top:0;background:var(--bg);z-index:1;padding-block:4px}
    th button{border:0;padding:4px 0;border-radius:4px;display:flex;align-items:center;gap:8px;text-align:left;background:none}
    th[aria-sort]:not([aria-sort=none]) button{color:var(--ink)}th button:after{content:"↕";opacity:.5}
    th[aria-sort=ascending] button:after{content:"↑";opacity:1}th[aria-sort=descending] button:after{content:"↓";opacity:1}
    td{white-space:pre-wrap}td button{color:var(--ink)}tr:hover td,tr:focus-within td{background:var(--tint)}
    td:first-child,th:first-child{padding-left:2px}td:last-child,th:last-child{padding-right:2px}
    .pages{display:flex;flex-wrap:wrap;gap:6px}footer button{padding-inline:10px}
    .detail{padding-top:16px}dl{margin:14px 0 0}dt{border-top:1px solid var(--line);padding:10px 0 4px;color:var(--dim);font-size:.92em}
    dd{margin:0 0 12px;white-space:pre-wrap;font-size:1.05em}
    @container (max-width:510px){
      table,thead,tbody{display:block}
      thead tr{display:flex;flex-wrap:wrap;column-gap:14px}
      th{min-width:0;position:static;padding:0;border:0}
      th:last-child:not(:has(button)){display:none}
      tbody tr{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;
        gap:4px 10px;padding-block:12px;border-top:1px solid var(--line)}
      td,td:first-child,td:last-child{padding:0;min-width:0;max-width:none;border:0;grid-column:1}
      td:first-child{font-weight:600}
      td[data-label]:not(:first-child)::before{content:attr(data-label) " · ";color:var(--dim)}
      td:not([data-label]){grid-column:2;grid-row:1/3}
    }
  `, `
    <div class="list">
      <div class="tools" part="toolbar">
        <input type="search" maxlength="128" aria-label="Rechercher dans les lignes" placeholder="Rechercher…">
        <select aria-label="Rechercher dans la colonne"><option value="">Toutes les colonnes</option></select>
      </div>
      <div class="scroll" part="scroll" tabindex="0" role="region" aria-label="Résultats">
        <table aria-labelledby="heading"><thead><tr></tr></thead><tbody></tbody></table>
      </div>
      <footer part="pagination"><span role="status"></span><div class="pages">
        <button type="button" class="prev" disabled>Précédent</button><button type="button" class="next" disabled>Suivant</button>
      </div></footer>
    </div>
    <div class="detail" part="detail" hidden><button type="button" part="action">← Retour à la liste</button><dl></dl></div>
  `, refresh);
  const search = find<HTMLInputElement>("input"), filter = find<HTMLSelectElement>("select");
  const next = find<HTMLButtonElement>(".next"), prev = find<HTMLButtonElement>(".prev");
  const body = find<HTMLTableSectionElement>("tbody"), header = find("thead tr");
  const list = find(".list"), detail = find(".detail"), back = find<HTMLButtonElement>(".detail button");
  const fields = find("dl"), position = find("footer span");
  const source = client.from(spec.table);
  let columns = spec.columns, labels = spec.labels, details = spec.detail;
  let sort: string | undefined, descending = false, offset = 0, selected = "", returnTo = "";
  let debounce: ReturnType<typeof setTimeout>;
  const reset = () => { offset = 0; refresh(); };
  search.oninput = () => { clearTimeout(debounce); debounce = setTimeout(reset, 220); };
  lifetime.addEventListener("abort", () => clearTimeout(debounce), { once: true });
  filter.onchange = reset;
  prev.onclick = () => { offset = Math.max(0, offset - spec.size); refresh(); };
  next.onclick = () => { offset += spec.size; refresh(); };
  back.onclick = () => {
    returnTo = selected;
    selected = "";
    detail.hidden = true;
    list.hidden = false;
    fields.replaceChildren();
    refresh();
  };
  function headings() {
    columns.forEach((key, i) => {
      const option = element("option", labels[i]);
      option.value = key;
      filter.append(option);
      const th = element("th"), control = element("button", labels[i], "sort");
      th.scope = "col";
      control.type = "button";
      control.onclick = () => { descending = sort === key && !descending; sort = key; reset(); };
      th.append(control);
      header.append(th);
    });
    if (spec.action) header.append(element("th", "Action"));
  }
  function clear(message: string) {
    status.textContent = message;
    position.textContent = "";
    body.replaceChildren();
    fields.replaceChildren();
    prev.disabled = next.disabled = true;
  }
  async function load(signal: AbortSignal) {
    if (!columns.length || (details && !details.length)) {
      const schema = await source.describe();
      if (signal.aborted) return;
      const visible = Object.keys(schema.columns).filter(key => schema.columns[key] !== "json").sort().slice(0, 12);
      if (!visible.length) return clear("Cette table ne contient aucune colonne affichable.");
      if (!columns.length) { columns = visible; labels = visible.map(k => k.replaceAll("_", " ")); }
      if (details && !details.length) details = visible;
    }
    if (!header.childElementCount) headings();
    if (selected && details) {
      const result = await source.select(details.join(",")).eq("id", selected).maybeSingle();
      if (signal.aborted) return;
      if (result.error) throw result.error;
      if (!result.data) return clear("Cette fiche n’est plus disponible.");
      fields.replaceChildren();
      for (const key of details) {
        fields.append(element("dt", labels[columns.indexOf(key)] ?? key.replaceAll("_", " ")),
          element("dd", display(result.data[key], key), "field"));
      }
      status.textContent = "";
      return;
    }
    const term = search.value.trim();
    const rows = await transport.request("db.query", { action: "browse", table: spec.table, browse: {
      columns, offset, limit: spec.size, includeId: !!spec.action,
      ...(sort && { sort, descending }), ...(term && { search: term, ...(filter.value && { filter: filter.value }) }),
    } }, signal);
    if (signal.aborted) return;
    if (!Array.isArray(rows) || rows.length > spec.size + 1 || !rows.every(isRecord)) throw invalidResponse();
    if (!rows.length && offset) { reset(); return; }
    header.querySelectorAll("th").forEach((th, i) => {
      if (columns[i]) th.setAttribute("aria-sort", sort === columns[i] ? descending ? "descending" : "ascending" : "none");
    });
    const data = rows.slice(0, spec.size);
    const fragment = document.createDocumentFragment();
    let focus: HTMLButtonElement | undefined;
    for (const row of data) {
      const tr = element("tr", undefined, "row");
      columns.forEach((key, index) => {
        const cell = element("td", display(row[key], key), (index === 0 ? "cell primary " : "cell ") + "column-" + key);
        cell.dataset.label = labels[index];
        tr.append(cell);
      });
      if (spec.action) {
        const id = row.id;
        if (typeof id !== "string" || !id) throw invalidResponse();
        const cell = element("td"), action = element("button", spec.action, "action");
        if (returnTo === id) focus = action;
        action.type = "button";
        action.setAttribute("aria-label", spec.action + " · " + (tr.firstChild?.textContent ?? "").slice(0, 80));
        action.onclick = () => {
          const event = new CustomEvent("milk-row", { bubbles: true, composed: true, cancelable: true,
            detail: { table: spec.table, id, row: Object.fromEntries(columns.map(k => [k, row[k]])) } });
          if (!host.dispatchEvent(event) || !details || lifetime.aborted) return;
          selected = id;
          list.hidden = true;
          detail.hidden = false;
          // Do not retain records in a hidden list after a permission change.
          body.replaceChildren();
          back.focus();
          refresh();
        };
        cell.append(action);
        tr.append(cell);
      }
      fragment.append(tr);
    }
    body.replaceChildren(fragment);
    if (returnTo) (focus ?? search).focus();
    returnTo = "";
    status.textContent = data.length ? "" : term ? "Aucune ligne trouvée." : "Aucune ligne pour le moment.";
    position.textContent = data.length ? (offset + 1) + " – " + (offset + data.length) : "";
    prev.disabled = !offset;
    next.disabled = rows.length <= spec.size || offset + spec.size > 10_000_000;
  }
  return { button, load, clear };
}
