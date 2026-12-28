import { useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Clock3, Columns3, Database, LockKeyhole, Plus, Users } from "lucide-react";
import type { DatabaseSchema } from "../../../../packages/core/src/index.js";
import { generatedColumns } from "../../../../packages/core/src/schema-change.js";
import { type DraftProps, workingId } from "./Draft.js";
import { CopyLine, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { workingTables } from "./tables.js";
import { columnTypes } from "./column-types.js";
import { SchemaEditor } from "./SchemaEditor.js";
import "./schema-editor.css";

export function Data(props: DraftProps) {
  if (props.app.database !== "ready" && props.app.database !== "disabled")
    return <p role="alert">Base indisponible. Actualisez la page pour réessayer.</p>;
  return <Tables key={workingId(props.app)} {...props} />;
}

function Tables(props: DraftProps) {
  const { app } = props;
  const [modal, setModal] = useState<"table" | "columns">();
  const [table, setTable] = useState<string>(() => {
    const saved = history.state?.milkTable;
    return saved?.revisionId === workingId(app) && app.tables.includes(saved.table) ? saved.table : app.tables[0];
  });
  const { data, error, retry } = useLoad<DatabaseSchema["tables"]>(signal => workingTables(app, signal));
  if (!data) return <Loading error={error} retry={retry} />;
  const dialog = modal && <SchemaEditor {...props} tables={data} close={() => setModal(undefined)}
    target={modal === "columns" ? table : undefined} />;
  const create = <button className="button primary" onClick={() => setModal("table")}><Plus />Créer une table</button>;
  if (!table) return <div className="data-workspace">
    <div className="sheet data-intro">
      <Database aria-hidden="true" />
      <h2>Votre première table</h2>
      <p>Gardez des notes personnelles, partagez un inventaire ou enregistrez un relevé chaque matin.
        Définissez les colonnes et testez-les dans un brouillon.</p>
      {create}
    </div>
    {dialog}
  </div>;
  const { columns, visibility } = data[table];
  const personal = visibility === "personal";
  const fields = ["id", ...Object.keys(columns).slice(0, 2)].join(", ");
  return (
    <div className="stack data-workspace">
      <div className="row flow">
        <h2>{app.version && app.review?.state !== "draft" ? "Données en ligne · v" + app.version : "Données du brouillon"}</h2>
        {create}
      </div>
      <section className="sheet data-structure" aria-label="Structure de la table">
        <div className="row flow">
          <select aria-label="Table" value={table} onChange={(e) => {
            setTable(e.target.value);
            history.replaceState({ ...history.state, milkTable: { table: e.target.value, revisionId: workingId(app) } }, "");
          }}>
            {app.tables.map(name => <option key={name}>{name}</option>)}
          </select>
          <button className="button" onClick={() => setModal("columns")}><Columns3 />Ajouter des colonnes</button>
        </div>
        <div className="row flow">
          <small>{personal ? <LockKeyhole /> : visibility === "report" ? <Clock3 /> : <Users />}
            {personal ? "Personnelles · vos lignes uniquement" : visibility === "report" ?
              "Relevés · lecture interne, ajout par tâche" : "Partagées avec les membres de l’application"}</small>
          {!personal && <a className="text-link" href="#taches">Ouvrir les tâches</a>}
        </div>
        <ul aria-label="Colonnes">
          {Object.entries(columns).map(([name, type]) =>
            <li key={name}><code>{name}</code><span>{columnTypes[type]}</span></li>)}
        </ul>
      </section>
      {dialog}
      <Rows key={table} table={table} slug={app.slug} revisionId={app.review?.revisionId} />
      <details className="sheet">
        <summary>Exemple TypeScript · {table}</summary>
        <p>
          Exécutez <code>milk types</code>, puis importez le client généré après le chargement de /sdk.js.
        </p>
        <CopyLine
          key={table}
          label="la requête"
          value={`import { milk } from "./milk/client";
const { data, error } = await milk.from("${table}").select("${fields}");
if (error) throw new Error(error.message);
const ids = data.map(row => row.id);`}
        />
      </details>
    </div>
  );
}

function Rows({ slug, table, revisionId }: { slug: string; table: string; revisionId?: string }) {
  const [state, set] = useState<Page>({ offset: 0, limit: 50, sort: "created_at", direction: "desc" });
  return <PageRows key={JSON.stringify(state)} slug={slug} table={table} revisionId={revisionId} state={state} set={set} />;
}
type Page = { offset: number; limit: number; sort: string; direction: "asc" | "desc" };

function PageRows({ slug, table, revisionId, state, set }: { slug: string; table: string; revisionId?: string; state: Page; set(page: Page): void }) {
  const { data, error, retry } = useLoad((signal) => call("data", { slug, table }, { ...state, ...(revisionId && { revisionId }) }, signal));
  if (!data) return <Loading error={error} retry={retry} />;
  const { offset, limit, sort, direction } = state;
  const { total, rows } = data;
  if (!rows.length && !offset) return <p>Aucune ligne visible pour votre compte.</p>;
  // A full page without a count may be followed by more rows. Keep Back
  // available if an exact multiple or concurrent removal leaves an empty page.
  const next = offset + limit;
  const hasNext = next <= 10_000_000 && (total === undefined ? rows.length === limit : next < total);
  const range = (offset + 1).toLocaleString("fr-FR") + "–" + (offset + rows.length).toLocaleString("fr-FR");
  const caption = !rows.length ? "Aucune autre ligne." : total === undefined
    ? "Lignes " + range : range + " sur " + total.toLocaleString("fr-FR") + " ligne" + (total === 1 ? "" : "s");
  // Keep the business fields visible on a phone. Generated IDs can each fill the viewport.
  const keys = new Set(rows.flatMap(row => Object.keys(row)));
  const columns = [...keys].filter(key => !generatedColumns.includes(key));
  columns.push(...["created_at", "id", "user_id"].filter(key => keys.has(key)));
  return (
    <div className="db-results">
      <div className="row flow db-tools">
        <small aria-live="polite">{caption}</small>
        <div className="actions">
          <select aria-label="Lignes par page" value={limit} onChange={event => set({ ...state, offset: 0, limit: Number(event.target.value) })}>
            {[25, 50, 100, 250].map(n => <option value={n} key={n}>{n} par page</option>)}
          </select>
          <button type="button" className="icon-button" disabled={!offset} aria-label="Page précédente"
            onClick={() => set({ ...state, offset: Math.max(0, offset - limit) })}><ChevronLeft /></button>
          <button type="button" className="icon-button" disabled={!hasNext} aria-label="Page suivante"
            onClick={() => set({ ...state, offset: next })}><ChevronRight /></button>
        </div>
      </div>
      {!!rows.length && <div className="table-scroll" tabIndex={0} role="region" aria-label={table}>
      <table>
        <thead>
          <tr>
            {columns.map((name) => (
              <th key={name} aria-sort={sort === name ? (direction === "asc" ? "ascending" : "descending") : "none"}>
                <button onClick={() => set({ ...state, offset: 0, sort: name, direction: sort === name && direction === "asc" ? "desc" : "asc" })}>
                  {name} {sort !== name ? <ArrowUpDown /> : direction === "asc" ? <ArrowUp /> : <ArrowDown />}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {columns.map((name) => {
                const value = Object.hasOwn(row, name) ? row[name] : undefined;
                return (
                  <td key={name} className={generatedColumns.includes(name) ? "generated" : undefined}>
                    {typeof value === "string" ? value : (JSON.stringify(value) ?? "—")}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      </div>}
    </div>
  );
}
