import { useState } from "react";
import type { DatabaseSchema, Job, JobStatus } from "../../../../packages/core/src/index.js";
import { Dialog, Failure, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { schema } from "./Data.js";
import { makeDraft, Source, type DraftProps } from "./Draft.js";
import { useMutation } from "./shared.js";

type Tables = DatabaseSchema["tables"];
type Column = Tables[string]["columns"][string];
type Props = DraftProps & { close(): void; current?: JobStatus };
const options = (keys: string[]) => keys.map(key => <option key={key} value={key}>{key}</option>);
const get = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const zones = ["UTC", ...Intl.supportedValuesOf("timeZone")];
const frequencies = [
  ["0 8 * * *", "Tous les jours à 8 h"], ["0 9 * * 1-5", "En semaine à 9 h"],
  ["0 9 * * 1", "Le lundi à 9 h"], ["0 0 1 * *", "Le 1er du mois à minuit"],
  ["0 * * * *", "Toutes les heures"], ["*/15 * * * *", "Toutes les 15 minutes"],
];
function Clock({ current }: Pick<Props, "current">) {
  const pattern = current?.definition.cron ?? frequencies[0][0];
  const [frequency, setFrequency] = useState(frequencies.some(([key]) => key === pattern) ? pattern : "");
  return <>
    <div className="job-pair">
      <label>Fréquence
        <select name="preset" value={frequency} onChange={e => setFrequency(e.target.value)}>
          {frequencies.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          <option value="">Cron personnalisé</option>
        </select>
      </label>
      <label>Fuseau horaire
        <input name="timezone" list="job-zones" required maxLength={100}
          defaultValue={current ? current.definition.timezone ?? "UTC" : Intl.DateTimeFormat().resolvedOptions().timeZone} />
        <datalist id="job-zones">{options(zones)}</datalist>
      </label>
    </div>
    {!frequency && <label>Expression cron à cinq champs
      <input name="cron" placeholder="30 7 * * 1-5" defaultValue={pattern} required maxLength={128} />
      <small>Minutes · heures · jour du mois · mois · jour de la semaine</small>
    </label>}
  </>;
}

function Field({ name, type, tables }: { name: string; type: Column; tables: Tables }) {
  const [method, setMethod] = useState("");
  const numeric = (table: string) => Object.keys(tables[table].columns).filter(k => tables[table].columns[k] === "number");
  const sources = Object.keys(tables).filter(key => method === "count" || numeric(key).length);
  const [source, setSource] = useState("");
  const from = sources.includes(source) ? source : sources[0];
  return <div className="job-field">
    <label>{name} <small>{type}</small>
      <select aria-label={"Source de " + name} name={"method_" + name} value={method} onChange={e => setMethod(e.target.value)}>
        <option value="">Ignorer</option>
        <option value="value">Valeur fixe</option>
        {type === "text" && <><option value="today">Date locale</option><option value="now">Horodatage UTC</option></>}
        {type === "number" && <>
          <option value="count">Nombre de lignes</option><option value="sum">Somme</option>
          <option value="avg">Moyenne</option><option value="min">Minimum</option><option value="max">Maximum</option>
        </>}
      </select>
    </label>
    {method === "value" && <Value field={"data_" + name} type={type} label={"Valeur de " + name} />}
    {["count", "avg", "sum", "min", "max"].includes(method) && <div className="job-pair">
      <label>Table source
        <select required name={"from_" + name} value={from} onChange={e => setSource(e.target.value)}>{options(sources)}</select>
      </label>
      {method !== "count" && <label>Colonne
        <select required name={"column_" + name}>{options(numeric(from))}</select>
      </label>}
    </div>}
  </div>;
}

function Value({ field, type, label }: { field: string; type: Column; label: string }) {
  return type === "boolean"
    ? <select aria-label={label} name={field}><option value="true">Vrai</option><option value="false">Faux</option></select>
    : <input name={field} aria-label={label} required maxLength={2048} type={type === "number" ? "number" : "text"}
        step={type === "number" ? "any" : undefined} placeholder={label} />;
}
function read(form: FormData, field: string, type: Column) {
  const value = get(form, field);
  return type === "number" ? Number(value) : type === "boolean" ? value === "true" : value;
}

function BalanceFields({ slug, columns }: { slug: string; columns: Tables[string]["columns"] }) {
  const { data, error, retry } = useLoad(async signal => {
    const config = await call("appConfig", { slug }, {}, signal);
    return config.actions.filter(a => a.method === "GET" && a.response === "balance" && a.enabled);
  });
  const targets = (kind: Column) => Object.keys(columns).filter(key => columns[key] === kind);
  const numbers = targets("number");
  const text = targets("text");
  if (!numbers.length || !text.length) return <p role="status">Choisissez une table avec une colonne numérique pour le montant et une colonne texte pour la devise.</p>;
  if (!data) return <Loading error={error} retry={retry} />;
  if (!data.length) return <p role="status">Dans Variables, ajoutez Stripe et choisissez « Consulter le solde ». Vous pourrez ensuite planifier ce relevé.</p>;
  return <fieldset className="job-fields">
    <legend>Solde disponible</legend>
    <div className="job-pair">
      <label>Compte Stripe
        <select name="api" required>
          {data.map(a => <option value={a.name} key={a.name}>
            {a.label} · {a.name}{a.authorized ? "" : " · Accès à demander"}
          </option>)}
        </select>
      </label>
      <label>Devise du relevé
        <input name="currency" defaultValue="EUR" required pattern="[a-zA-Z]{3}" maxLength={3}
          autoCapitalize="characters" spellCheck={false} title="Trois lettres, par exemple EUR" />
      </label>
    </div>
    <div className="job-pair">
      <label>Colonne du montant
        <select name="amountColumn" required defaultValue={numbers.find(n => n === "minor" || n === "centimes")}>{options(numbers)}</select>
      </label>
      <label>Colonne de la devise
        <select name="currencyColumn" required defaultValue={text.find(n => n === "currency" || n === "devise")}>{options(text)}</select>
      </label>
    </div>
    <small>Milk déclare cette lecture dans le brouillon. Une fois la tâche activée, chaque relevé ajoute une ligne datée avec le montant dans l’unité Stripe (centimes pour l’euro). Sans réponse ou sans cette devise, aucune ligne ne sera créée.</small>
  </fieldset>;
}

function Action({ slug, table, tables }: { slug: string; table: string; tables: Tables }) {
  const [filter, setFilter] = useState("");
  const [operation, setOperation] = useState("insert");
  const update = operation === "update";
  const columns = tables[table].columns;
  const report = tables[table].visibility === "report";
  const sources = report ? tables : Object.fromEntries(Object.entries(tables).filter(([, t]) => t.visibility === "team"));
  return <>
    <div className="job-pair">
      <label>Action
        <select name="action" value={operation} onChange={e => setOperation(e.target.value)}>
          <option value="insert">Ajouter une ligne</option>
          {report ? <option value="stripe_balance">Relever le solde Stripe</option> :
            <option value="update">Mettre à jour</option>}
        </select>
      </label>
      {update && <label>Si la colonne
        <select name="filter" required value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="">Choisir…</option>{options(Object.keys(columns))}
        </select>
      </label>}
    </div>
    {update && filter && <label>Est égale à <Value key={filter} field="equals" type={columns[filter]} label="Valeur du filtre" /></label>}
    {operation === "stripe_balance" ? <BalanceFields slug={slug} columns={columns} /> : <fieldset className="job-fields">
      <legend>Colonnes à remplir</legend>
      {Object.entries(columns).map(([name, type]) => <Field key={name} name={name} type={type} tables={sources} />)}
    </fieldset>}
  </>;
}

function build(form: FormData, table: string, tables: Tables): Job["action"] {
  if (get(form, "action") === "stripe_balance") return {
    type: "stripe_balance", table, api: get(form, "api"), currency: get(form, "currency").toLowerCase(),
    amountColumn: get(form, "amountColumn"), currencyColumn: get(form, "currencyColumn"),
  };
  const values: Extract<Job["action"], { type: "insert" }>["values"] = {};
  const columns = tables[table].columns;
  for (const [name, type] of Object.entries(columns)) {
    const method = get(form, "method_" + name);
    if (!method) continue;
    if (method === "value") values[name] = read(form, "data_" + name, type);
    else if (method === "today" || method === "now") values[name] = { clock: method };
    else if (method === "count" || method === "sum" || method === "min" || method === "max" || method === "avg") {
      values[name] = { aggregate: method, from: get(form, "from_" + name), column: get(form, "column_" + name) || undefined };
    }
  }
  if (get(form, "action") === "insert") return { table, values, type: "insert" };
  const filter = get(form, "filter");
  return { table, values, type: "update", where: { [filter]: read(form, "equals", columns[filter]) } };
}

export function JobEditor({ app, drafted, current, close }: Props) {
  const load = useLoad(async signal => {
    const tables = await schema(app, signal);
    return Object.fromEntries(Object.entries(tables).filter(([, t]) => t.visibility !== "personal"));
  });
  const { busy, run, error } = useMutation();
  const [table, setTable] = useState(current?.definition.action.table ?? "");
  const [hint, setHint] = useState("");
  return <Dialog title={current ? "Modifier la fréquence" : "Nouvelle tâche"} close={close} busy={busy}>
    {!load.data ? <Loading error={load.error} retry={load.retry} /> :
    !Object.keys(load.data).length ? <p>Ajoutez une table d’équipe ou une table de relevés dans le schéma pour planifier une écriture.</p> :
    <form className="job-form" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const action = current?.definition.action ?? build(form, table, load.data!);
      if (action.type === "stripe_balance") {
        if (!action.api || !action.amountColumn || !action.currencyColumn) return setHint("Sélectionnez un compte et les deux colonnes du relevé.");
      } else if (!Object.keys(action.values).length) return setHint("Choisissez au moins une colonne à remplir.");
      setHint("");
      void run(async () => {
        await makeDraft({ app, drafted }, form, {
          ...(action.type === "stripe_balance" && { api: action.api }),
          job: { name: get(form, "name"), definition: {
            cron: get(form, "preset") || get(form, "cron"), timezone: get(form, "timezone"), action,
          } },
        });
        close();
      });
    }}>
      <Source app={app} />
      <label>Nom de la tâche
        <input name="name" required data-autofocus={!current || undefined} pattern="[a-z][a-z0-9_]*" maxLength={63}
          defaultValue={current?.name} readOnly={!!current} placeholder="rapport_quotidien" autoCapitalize="none" />
      </label>
      <Clock current={current} />
      {current ? <small>L’action sur {table} sera conservée.</small> : <>
        <label>Table de destination
          <select name="table" required value={table} onChange={e => setTable(e.target.value)}>
            <option value="">Choisir une table…</option>
            {Object.entries(load.data).filter(([, t]) => Object.keys(t.columns).length).map(([key, t]) =>
              <option key={key} value={key}>{key}{t.visibility === "report" && " · Relevés"}</option>)}
          </select>
        </label>
        {!Object.values(load.data).some(t => t.visibility === "report") &&
          <small>Pour conserver un solde Stripe en lecture seule, déclarez une table avec <code>visibility: report</code>, un montant numérique et une devise texte.</small>}
        {table && <Action key={table} slug={app.slug} table={table} tables={load.data} />}
      </>}
      <small>La tâche sera ajoutée à un brouillon. Une fois la version publiée, activez-la dans Tâches.</small>
      <Failure error={hint || error} />
      <button className="button primary" disabled={busy}>{busy ? "Création…" : "Créer le brouillon"}</button>
    </form>}
  </Dialog>;
}
