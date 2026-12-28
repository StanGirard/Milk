import { useState } from "react";
import { LockKeyhole, Users } from "lucide-react";
import { DatabaseSchemaSchema, type AppDetail } from "../../../../packages/core/src/index.js";
import { CopyLine, Loading } from "../ui.js";
import { call, FailureResponse, useLoad } from "./api.js";

async function schema(app: AppDetail, signal: AbortSignal) {
  const [checkout, { parse }] = await Promise.all([
    call("checkout", { slug: app.slug }, {}, signal),
    import("yaml"),
  ]);
  if (
    checkout.version !== app.version ||
    checkout.revisionId !== app.revisionId ||
    checkout.manifest.app !== app.slug
  )
    throw new FailureResponse(409);
  const path = checkout.manifest.services?.database?.schema;
  if (!path) throw new Error();
  const bytes = Uint8Array.from(atob(checkout.source[path]), (c) => c.charCodeAt(0));
  const yaml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const { tables } = DatabaseSchemaSchema.parse(parse(yaml, { maxAliasCount: 0, logLevel: "error" }));
  if (!app.tables.every((table) => Object.hasOwn(tables, table))) throw new FailureResponse(409);
  return tables;
}

export function Data({ app }: { app: AppDetail }) {
  if (app.database === "disabled") return <p>Base de données désactivée.</p>;
  if (app.database !== "ready")
    return <p role="alert">Base indisponible. Actualisez la page pour réessayer.</p>;
  if (!app.tables.length) return <p>Aucune table en ligne.</p>;
  return <Tables app={app} />;
}

function Tables({ app }: { app: AppDetail }) {
  const [table, setTable] = useState(app.tables[0]);
  const { data, error, retry } = useLoad((signal) => schema(app, signal));
  if (!data) return <Loading error={error} retry={retry} />;
  const { columns, visibility } = data[table];
  const personal = visibility === "personal";
  const fields = ["id", ...Object.keys(columns).slice(0, 2)].join(", ");
  return (
    <div className="stack">
      <div className="row flow">
        <h2>{app.version ? "Données en ligne · v" + app.version : "Données du brouillon"}</h2>
        <select aria-label="Table" value={table} onChange={(e) => setTable(e.target.value)}>
          {app.tables.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </div>
      <div className="row flow">
        <span className="tag">
          {personal ? <LockKeyhole /> : <Users />}
          {personal ? "Personnelles · vos lignes uniquement" : "Partagées avec les membres de l’application"}
        </span>
        <small>
          {Object.entries(columns)
            .map(([name, type]) => name + " (" + type + ")")
            .join(" · ")}
        </small>
      </div>
      <Rows key={table} table={table} slug={app.slug} />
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

function Rows({ slug, table }: { slug: string; table: string }) {
  const { data, error, retry } = useLoad((signal) => call("data", { slug, table }, {}, signal));
  if (!data) return <Loading error={error} retry={retry} />;
  if (!data.rows.length) return <p>Aucune ligne visible pour votre compte.</p>;
  const columns = Array.from(new Set(data.rows.flatMap((row) => Object.keys(row))));
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={table}>
      <table>
        <thead>
          <tr>
            {columns.map((name) => (
              <th key={name}>{name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row, index) => (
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
    </div>
  );
}
