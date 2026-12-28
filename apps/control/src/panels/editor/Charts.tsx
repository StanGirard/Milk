import { useLayoutEffect, useMemo, useState } from "react";
import { Check, Plus, Trash2 } from "lucide-react";
import type { DatabaseSchema } from "../../../../../packages/core/src/index.js";
import { parseTrend, tones, type MetricFormat, type Trend } from "../../../../../packages/core/src/trends.js";
import { Loading } from "../../ui.js";
import { useLoad } from "../api.js";
import type { WorkingApp } from "../Draft.js";
import { FormatField } from "../metric-format.js";
import { workingTables } from "../tables.js";
import { chartLayout, chartMarkup } from "./graphs.js";

export type ChartsProps = { app: WorkingApp; html: string; replace(html: string): void };
type Panel = ChartsProps & { scene?: Document; pointed?: { index: number } };
type Tables = DatabaseSchema["tables"];
const colors = { blue: "Bleu", purple: "Violet", green: "Vert", orange: "Orange" };
const readable = (key: string) => key[0].toUpperCase() + key.slice(1).replaceAll("_", " ");
const numbers = (table: Tables[string]) => Object.keys(table.columns).filter(c => table.columns[c] === "number");

export function Charts({ app, ...props }: Panel) {
  const { data, error, retry } = useLoad<Tables>(signal => workingTables(app, signal));
  if (!data) return <Loading error={error} retry={retry} />;
  return <Settings {...props} tables={data} />;
}

function Settings({ tables, html, scene, replace, pointed }: Omit<Panel, "app"> & { tables: Tables }) {
  const layout = useMemo(() => chartLayout(html), [html]);
  const [selected, select] = useState<number | undefined>(layout.plots[0]?.start);
  useLayoutEffect(() => {
    if (pointed) select(layout.plots[pointed.index]?.start);
  }, [pointed]);
  const index = layout.plots.findIndex(item => item.start === selected);
  const current = layout.plots[index];
  useLayoutEffect(() => {
    if (!scene || !current) return;
    // The editor never runs the SDK inside the static frame.
    let handle = 0;
    function center() {
      cancelAnimationFrame(handle);
      handle = requestAnimationFrame(() => {
        const card = scene?.querySelector('[data-milk-plot="' + index + '"]');
        card?.scrollIntoView({ block: "center" });
      });
    }
    center();
    const observer = new ResizeObserver(center);
    if (scene.defaultView?.frameElement) observer.observe(scene.defaultView.frameElement);
    return () => { observer.disconnect(); cancelAnimationFrame(handle); };
  }, [scene, current, index]);
  const choices = Object.keys(tables).filter(t => numbers(tables[t]).length).sort((a, b) =>
    Number(tables[b].visibility === "report") - Number(tables[a].visibility === "report"));
  if (!layout.sdk || layout.bottom < 0 || layout.top < 0) return <small>Pour ajouter une courbe, chargez /sdk.js et fermez la balise body dans index.html.</small>;
  if (!choices.length) return <small>Ajoutez d’abord une colonne numérique dans Données. Vous pouvez aussi planifier un relevé depuis Échanges.</small>;
  return <>
    {!!layout.plots.length && <select aria-label="Graphique de la maquette" value={current?.start ?? ""}
      onChange={event => select(event.target.value ? Number(event.target.value) : undefined)}>
      {layout.plots.map(({ spec, start }) => <option key={start} value={start}>{spec.label}</option>)}
      <option value="">+ Nouvelle courbe</option>
    </select>}
    <Form key={current ? chartMarkup(current.spec) + current.start : "new"}
      {...{ tables, choices }} initial={current?.spec} submit={(spec, top) => {
        const insert = current?.start ?? (top ? layout.top : layout.bottom);
        const block = chartMarkup(spec);
        const newline = html.includes("\r\n") ? "\r\n" : "\n";
        replace(html.slice(0, insert) + block + (current ? "" : newline) + html.slice(current?.end ?? insert));
        select(insert);
      }} />
    {current && <button className="button" type="button" onClick={() => {
      const after = html.slice(current.end).replace(/^\r?\n/, "");
      replace(html.slice(0, current.start) + after);
    }}><Trash2 />Retirer la courbe</button>}
  </>;
}

function Form({ tables, choices, initial, submit }: {
  tables: Tables; choices: string[]; initial?: Trend; submit(spec: Trend, top: boolean): void;
}) {
  const [table, choose] = useState(initial && choices.includes(initial.table) ? initial.table : choices[0]);
  const [label, title] = useState(initial?.label);
  const [format, change] = useState<MetricFormat>(initial?.format ?? "number");
  const [tone, paint] = useState<Trend["tone"]>(initial?.tone ?? "blue");
  const [changed, dirty] = useState(false);
  return <form className="ed-chart" onChange={() => dirty(true)} onSubmit={event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const spec = parseTrend({ table, label: String(form.get("label")), column: String(form.get("column")),
      points: String(form.get("points")), format, tone });
    if (spec) { submit(spec, form.get("placement") === "top"); dirty(false); }
  }}>
    <label>Table des mesures
      <select value={table} onChange={e => choose(e.target.value)}>
        {choices.map(t => <option key={t} value={t}>{t}</option>)}
      </select>
    </label>
    <label>Colonne numérique
      <select name="column" key={table} defaultValue={initial?.table === table ? initial.column : undefined}>
        {numbers(tables[table]).map(c => <option key={c}>{c}</option>)}
      </select>
    </label>
    <label>Titre du graphique
      <input required name="label" maxLength={80} value={label ?? readable(table)} onChange={e => title(e.target.value)} />
    </label>
    <FormatField value={format} change={change} />
    <label>Dernières lignes à lire
      <input name="points" required type="number" min={2} max={90} defaultValue={initial?.points ?? 30} />
    </label>
    {!initial && <label>Emplacement
      <select name="placement">
        <option value="bottom">Fin de la page</option>
        <option value="top">Début de la page</option>
      </select>
    </label>}
    <div className="ed-ink" role="group" aria-label="Couleur du graphique">
      {Object.entries(tones).map(([key, color]) => <button key={key} type="button" aria-pressed={tone === key}
        aria-label={colors[key as Trend["tone"]]} onClick={() => { paint(key as Trend["tone"]); dirty(true); }}>
        <span style={{ backgroundColor: color }}>{tone === key && <Check />}</span>
      </button>)}
    </div>
    <button className="button primary" disabled={(label !== undefined && !label.trim()) || (!!initial && !changed)}>
      {initial ? <><Check />Appliquer les réglages</> : <><Plus />Ajouter la courbe</>}
    </button>
    <small>La maquette affiche des exemples. Dans l’app, la courbe suit l’ordre de création des lignes visibles
      {tables[table].visibility === "report" ? " par les membres internes" :
        tables[table].visibility === "team" ? " par l’équipe et ses invités" : " par chaque personne"}.</small>
  </form>;
}
