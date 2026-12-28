import { useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, LockKeyhole, Users } from "lucide-react";
import type { WorkingApp } from "./Draft.js";
import { CopyLine, Loading } from "../ui.js";
import { call, FailureResponse, useLoad } from "./api.js";

export async function schema(app: WorkingApp, signal: AbortSignal) {
  if (app.review?.schema) return app.review.schema.tables;
  const result = await call("schema", { slug: app.slug }, {}, signal);
  if (result.version !== app.version || result.revisionId !== app.revisionId || !result.schema ||
      !app.tables.every(table => Object.hasOwn(result.schema!.tables, table))) throw new FailureResponse(409);
  return result.schema.tables;
}

export function Data({ app }: { app: WorkingApp }) {
  if (app.database === "disabled") return <p>Base de données désactivée.</p>;
  if (app.database !== "ready")
    return <p role="alert">Base indisponible. Actualisez la page pour réessayer.</p>;
  if (!app.tables.length) return <p>Aucune table en ligne.</p>;
  return <Tables app={app} />;
}

function Tables({ app }: { app: WorkingApp }) {
  const [table, setTable] = useState(app.tables[0]);
  const { data, error, retry } = useLoad((signal) => schema(app, signal));
  if (!data) return <Loading error={error} retry={retry} />;
  const { columns, visibility } = data[table];
  const personal = visibility === "personal";
  const fields = ["id", ...Object.keys(columns).slice(0, 2)].join(", ");
  return (
    <div className="stack">
      <div className="row flow">
        <h2>{app.version && app.review?.state !== "draft" ? "Données en ligne · v" + app.version : "Données du brouillon"}</h2>
        <select aria-label="Table" value={table} onChange={(e) => setTable(e.target.value)}>
          {app.tables.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </div>
      <div className="row flow">
        <span className="tag">
          {personal ? <LockKeyhole /> : <Users />}
          {personal ? "Personnelles · vos lignes uniquement" : visibility === "report" ?
            "Relevés · lecture interne, ajout par tâche" : "Partagées avec les membres de l’application"}
        </span>
        <small>
          {Object.entries(columns)
            .map(([name, type]) => name + " (" + type + ")")
            .join(" · ")}
        </small>
      </div>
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
  const columns = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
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
                  <td key={name}>{typeof value === "string" ? value : (JSON.stringify(value) ?? "—")}</td>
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
