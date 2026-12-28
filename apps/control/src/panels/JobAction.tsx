import { useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import type { AppExchangeReview } from "../../../../packages/core/src/index.js";
import { Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { columnTypes } from "./column-types.js";
import type { Action, Columns, Conditions, Tables, Values } from "./job-draft.js";

const options = (keys: string[]) => keys.map(key => <option key={key} value={key}>{key}</option>);
type Operation<T extends Action["type"]> = Extract<Action, { type: T }>;

function Value({ field, type, label, initial }: {
  field: string; type: Columns[string]; label: string; initial?: Conditions[string];
}) {
  if (type === "boolean") return <select aria-label={label} name={field} defaultValue={String(initial ?? true)}>
    <option value="true">Vrai</option><option value="false">Faux</option>
  </select>;
  if (type === "number") return <input name={field} aria-label={label} type="number" step="any"
    defaultValue={typeof initial === "number" ? initial : ""} required placeholder={label} />;
  return <textarea name={field} aria-label={label} rows={1} required={initial !== ""} maxLength={type === "json" ? 12290 : 2048}
    defaultValue={type === "json" ? JSON.stringify(initial) : String(initial ?? "")}
    placeholder={type === "json" ? '42, "texte", true ou null' : label} />;
}

function Filters({ id, columns, initial, required = false, changed }: {
  id: string; columns: Columns; initial?: Conditions; required?: boolean; changed(): void;
}) {
  const keys = Object.keys(columns);
  const [rows, setRows] = useState(() => (initial ? Object.keys(initial) : required ? [""] : [])
    .map((column, key) => ({ column, key })));
  const next = useRef(rows.length);
  const add = rows.length < Math.min(16, keys.length);
  return <div className="job-conditions">
    {rows.map(({ column, key }, index) => <div key={key} className="job-condition">
      <label>{index ? "Et la colonne" : "Si la colonne"}
        <select name={id + ":filter"} required value={column}
          onChange={event => setRows(rows.map(item => item.key === key ? { ...item, column: event.target.value } : item))}>
          <option value="">Choisir…</option>
          {keys.map(name => <option value={name} key={name}
            disabled={rows.some(item => item.key !== key && item.column === name)}>{name}</option>)}
        </select>
      </label>
      {column && <Condition key={column} field={id + ":" + column} type={columns[column]} initial={initial?.[column]} />}
      {(!required || rows.length > 1) && <button className="icon-button" type="button" aria-label={"Retirer la condition " + (index + 1)}
        onClick={() => { changed(); setRows(rows.filter(item => item.key !== key)); }}><X /></button>}
    </div>)}
    {add && <button type="button" className="text-link" onClick={() => {
      changed();
      setRows([...rows, { key: next.current++, column: "" }]);
    }}>
      <Plus />{rows.length ? "Ajouter une condition" : "Filtrer le calcul"}</button>}
  </div>;
}

function Condition({ type, field, initial }: { type: Columns[string]; field: string; initial?: Conditions[string] }) {
  const [empty, setEmpty] = useState(initial === null);
  return <div>
    {!empty && <label>Est égale à <Value type={type} field={field} label="Valeur du filtre" initial={initial} /></label>}
    <label className="job-empty"><input type="checkbox" name={field + ":empty"} checked={empty}
      onChange={event => setEmpty(event.target.checked)} />{type === "json" ? "Valeur JSON null" : "Valeur vide (null)"}</label>
  </div>;
}

function Field({ name, type, tables, initial, changed }: {
  name: string; type: Columns[string]; tables: Tables; initial?: Values[string]; changed(): void;
}) {
  const calc = initial && typeof initial === "object" && "aggregate" in initial ? initial : undefined;
  const [method, setMethod] = useState<string>(initial === undefined ? "" : initial === null ? "null" :
    typeof initial !== "object" ? "value" : "clock" in initial ? initial.clock : initial.aggregate);
  const [origin, setOrigin] = useState(calc?.from ?? "");
  const numeric = (table: string) => Object.keys(tables[table].columns).filter(k => tables[table].columns[k] === "number");
  const calculation = ["count", "avg", "sum", "min", "max"].includes(method);
  const sources = calculation ? Object.keys(tables).filter(key => method === "count" || numeric(key).length) : [];
  const from = sources.includes(origin) ? origin : sources[0];
  return <div className="job-field">
    <label><span>{name} <small>{columnTypes[type]}</small></span>
      <select aria-label={"Source de " + name} name={"method_" + name} value={method} onChange={e => setMethod(e.target.value)}>
        <option value="">Ignorer</option>
        <option value="value">Valeur fixe</option>
        <option value="null">{type === "json" ? "Valeur JSON null" : "Valeur vide (null)"}</option>
        {type === "text" && <><option value="today">Date locale</option><option value="now">Horodatage UTC</option></>}
        {type === "number" && <>
          <option value="count">Nombre de lignes</option><option value="sum">Somme</option>
          <option value="avg">Moyenne</option><option value="min">Minimum</option><option value="max">Maximum</option>
        </>}
      </select>
    </label>
    {method === "value" && <Value field={"data_" + name} type={type} label={"Valeur de " + name}
      initial={typeof initial !== "object" ? initial : undefined} />}
    {calculation && <div className="job-pair">
      <label>Table source
        <select required name={"from_" + name} value={from} onChange={e => setOrigin(e.target.value)}>{options(sources)}</select>
      </label>
      {method !== "count" && <label>Colonne
        <select key={from} required name={"column_" + name} defaultValue={calc?.from === from ? calc.column : undefined}>
          {options(numeric(from))}
        </select>
      </label>}
    </div>}
    {calculation && from && <Filters key={from} id={"aggregate:" + name} columns={tables[from].columns} changed={changed}
      initial={calc?.from === from ? calc.where : undefined} />}
  </div>;
}

function BalanceFields({ slug, columns, current }: {
  slug: string; columns: Columns; current?: Operation<"stripe_balance">;
}) {
  const { data, error, retry } = useLoad(async signal => {
    const config = await call("appConfig", { slug }, {}, signal);
    return config.actions.filter(a => a.method === "GET" && a.response === "balance" && a.enabled);
  });
  const targets = (kind: Columns[string]) => Object.keys(columns).filter(key => columns[key] === kind);
  const numbers = targets("number");
  const text = targets("text");
  if (!numbers.length || !text.length) return <p role="status">Choisissez une table avec une colonne numérique pour le montant et une colonne texte pour la devise.</p>;
  if (!data) return <Loading error={error} retry={retry} />;
  if (!data.length && !current) return <p role="status">Dans <a className="text-link" href="#variables">Variables</a>, ajoutez Stripe et choisissez « Consulter le solde ». Vous pourrez ensuite planifier ce relevé.</p>;
  return <fieldset className="job-fields">
    <legend>Solde disponible</legend>
    <div className="job-pair">
      <label>Compte Stripe
        <select name="api" required defaultValue={current?.api}>
          {current && !data.some(a => a.name === current.api) && <option value={current.api}>{current.api} · Indisponible</option>}
          {data.map(a => <option value={a.name} key={a.name}>
            {a.label} · {a.name}{a.authorized ? "" : " · Accès à demander"}
          </option>)}
        </select>
      </label>
      <label>Devise du relevé
        <input name="currency" defaultValue={current?.currency.toUpperCase() ?? "EUR"} required pattern="[a-zA-Z]{3}" maxLength={3}
          autoCapitalize="characters" spellCheck={false} title="Trois lettres, par exemple EUR" />
      </label>
    </div>
    <div className="job-pair">
      <label>Colonne du montant
        <select name="amountColumn" required defaultValue={current?.amountColumn ?? numbers.find(n => n === "minor" || n === "centimes")}>{options(numbers)}</select>
      </label>
      <label>Colonne de la devise
        <select name="currencyColumn" required defaultValue={current?.currencyColumn ?? text.find(n => n === "currency" || n === "devise")}>{options(text)}</select>
      </label>
    </div>
    <small>Milk déclare cette lecture dans le brouillon. Une fois la tâche activée, chaque relevé ajoute une ligne datée avec le montant dans l’unité Stripe (centimes pour l’euro). Sans réponse ou sans cette devise, aucune ligne ne sera créée.</small>
  </fieldset>;
}

function MetricFields({ exchanges, numbers, current }: {
  exchanges: AppExchangeReview[]; numbers: string[]; current?: Operation<"app_snapshot">;
}) {
  const ready = exchanges.filter(row => row.definition.type === "metric" && row.definition.scheduled && row.status === "ready");
  if (!numbers.length) return <small>Ce relevé demande une colonne numérique.
    {" "}<a href="#donnees" className="text-link">Ajouter une colonne</a></small>;
  if (!ready.length && !current) return <small>Aucun indicateur partagé n’est disponible pour les tâches.
    {" "}<a href="#echanges" className="text-link">Ouvrir les échanges</a></small>;
  const unavailable = current && !ready.some(row => row.name === current.app);
  return <fieldset className="job-fields">
    <legend>Relevé d’une autre application</legend>
    <div className="job-pair">
      <label>Indicateur partagé
        <select name="metric" required defaultValue={current?.app}>
          {unavailable && <option value={current.app}>{current.app} · Indisponible</option>}
          {ready.map(row => <option key={row.name} value={row.name}>{row.name} · {row.definition.operation}</option>)}
        </select>
      </label>
      <label>Colonne du relevé
        <select name="column" required defaultValue={current?.column}>{options(numbers)}</select>
      </label>
    </div>
    <small>La tâche ajoute une ligne datée à chaque lecture réussie. Seule la valeur est enregistrée.</small>
    {unavailable && <small className="warning">L’ancien accès est indisponible.
      {" "}<a href="#echanges" className="text-link">Vérifier les échanges</a></small>}
  </fieldset>;
}

export function JobAction({ slug, table, tables, exchanges, current, changed }: {
  slug: string; table: string; tables: Tables; exchanges: AppExchangeReview[]; current?: Action; changed(): void;
}) {
  const [operation, setOperation] = useState<string>(current?.type ?? "insert");
  const columns = tables[table].columns;
  const report = tables[table].visibility === "report";
  const sources = report ? tables : Object.fromEntries(Object.entries(tables).filter(([, t]) => t.visibility === "team"));
  return <>
    <label>Action
      <select name="action" value={operation} onChange={e => setOperation(e.target.value)}>
        <option value="insert">Ajouter une ligne</option>
        {report ? <><option value="stripe_balance">Relever le solde Stripe</option>
          <option value="app_snapshot">Relever un indicateur partagé</option></> :
          <option value="update">Mettre à jour</option>}
      </select>
    </label>
    {operation === "update" && <Filters id="update" columns={columns} required changed={changed}
      initial={current?.type === "update" ? current.where : undefined} />}
    {operation === "stripe_balance" ? <BalanceFields slug={slug} columns={columns}
      current={current?.type === "stripe_balance" ? current : undefined} /> :
    operation === "app_snapshot" ? <MetricFields exchanges={exchanges} numbers={Object.keys(columns).filter(key => columns[key] === "number")}
      current={current?.type === "app_snapshot" ? current : undefined} /> :
    <fieldset className="job-fields">
      <legend>Colonnes à remplir</legend>
      {Object.entries(columns).map(([name, type]) =>
        <Field key={name} name={name} type={type} tables={sources} changed={changed}
          initial={current && "values" in current ? current.values[name] : undefined} />)}
    </fieldset>}
  </>;
}
