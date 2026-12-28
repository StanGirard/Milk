import { useState } from "react";
import { Plus, X } from "lucide-react";
import {
  AppAliasSchema, AppExportSchema, exportIssue, type AppExport,
} from "../../../../../packages/core/src/index.js";
import { Dialog, Failure } from "../../ui.js";
import { makeDraft } from "../Draft.js";
import { useMutation } from "../shared.js";
import { AliasField, DraftNote, operations, type Props } from "./shared.js";

type Metric = Extract<AppExport, { type: "metric" }>;
type Filter = { field: string; value: string; empty: boolean };

export function Operation({ initial, close, ...props }: Props & { initial?: string; close(): void }) {
  const { review } = props;
  const previous = initial && review.exports?.[initial] || undefined;
  const tables = Object.entries(review.schema?.tables ?? {}).filter(([, t]) => t.visibility !== "personal");
  const [name, setName] = useState(initial ?? "");
  const [table, select] = useState(previous?.table ?? tables[0]?.[0] ?? "");
  const [type, setType] = useState<AppExport["type"]>(previous?.type ?? "metric");
  const [aggregate, setAggregate] = useState<Metric["aggregate"]>(previous?.type === "metric" ? previous.aggregate : "count");
  const [column, choose] = useState(previous?.type === "metric" ? previous.column ?? "" : "");
  const [fields, pick] = useState(previous?.type === "insert" ? previous.fields : []);
  const [filters, setFilters] = useState<Filter[]>(() => Object.entries(previous?.type === "metric" ? previous.where ?? {} : {})
    .map(([field, value]) => ({ field, value: value === null ? "" : String(value), empty: value === null })));
  const { busy, run, error } = useMutation();
  const active = tables.find(([key]) => key === table)?.[1];
  const scalar = Object.entries(active?.columns ?? {}).filter(([key, kind]) => kind !== "json" && AppAliasSchema.safeParse(key).success);
  const numbers = scalar.filter(([, kind]) => kind === "number");
  const allowed = active?.visibility === "team" && scalar.length > 0;
  const available = scalar.filter(([key]) => !filters.some(row => row.field === key));
  const where = Object.fromEntries(filters.map(({ field, value, empty }) => [field, empty ? null :
    active?.columns[field] === "number" ? (value.trim() ? Number(value) : NaN) :
    active?.columns[field] === "boolean" ? value === "true" : value]));
  const result = AppExportSchema.safeParse(type === "insert" ? { type, table, fields } :
    { type, table, aggregate, column: aggregate === "count" ? undefined : column, where: filters.length ? where : undefined });
  const taken = !initial && Object.hasOwn(review.exports ?? {}, name);
  const valid = AppAliasSchema.safeParse(name).success && !taken && result.success && !exportIssue(result.data, review.schema ?? undefined);
  const change = (i: number, patch: Partial<Filter>) => setFilters(items => items.map((item, index) => i === index ? { ...item, ...patch } : item));
  return <Dialog title={initial ? "Modifier l’opération" : "Nouvelle opération"} close={close} busy={busy}>
    <form className="exchange-form" onSubmit={event => {
      event.preventDefault();
      if (!valid || !result.success) return;
      void run(async () => {
        await makeDraft(props, new FormData(), { exportAction: { name, definition: result.data } });
        close();
      });
    }}>
      <AliasField name={name} setName={setName} label="Nom de l’opération" fixed={!!initial} />
      {taken && <p className="danger">Cette opération existe déjà.</p>}
      {name && !AppAliasSchema.safeParse(name).success && <p className="danger">Choisissez un identifiant valide et non réservé.</p>}
      <label>Table à partager
        <select value={table} required onChange={event => {
          select(event.target.value); setFilters([]); pick([]); choose(""); setAggregate("count"); setType("metric");
        }}>
          {tables.map(([key, item]) => <option value={key} key={key}>{key} · {item.visibility === "report" ? "Relevés" : "Équipe"}</option>)}
        </select>
      </label>
      <label>Opération proposée
        <select value={type} onChange={event => setType(event.target.value === "insert" ? "insert" : "metric")}>
          <option value="metric">Lire un indicateur</option>
          <option value="insert" disabled={!allowed}>Ajouter une ligne</option>
        </select>
      </label>
      {type === "metric" ? <>
        <label>Calcul
          <select value={aggregate} onChange={event => {
            setAggregate(event.target.value as Metric["aggregate"]);
            if (!column && numbers.length) choose(numbers[0][0]);
          }}>
            {Object.entries(operations).map(([key, label]) => <option key={key} value={key}
              disabled={key !== "count" && !numbers.length}>{label}</option>)}
          </select>
        </label>
        {aggregate !== "count" && <label>Colonne de calcul
          <select value={column} onChange={event => choose(event.target.value)} required>
            {numbers.map(([key]) => <option key={key}>{key}</option>)}
          </select>
        </label>}
        {filters.map(({ field, value, empty }, i) => <div className="exchange-filter" key={i}>
          <select aria-label={"Filtre " + (i + 1)} value={field} onChange={event => {
            const field = event.target.value;
            change(i, { field, value: active?.columns[field] === "boolean" ? "true" : "", empty: false });
          }}>
            {scalar.filter(([key]) => key === field || available.some(([name]) => name === key)).map(([key]) => <option key={key}>{key}</option>)}
          </select>
          {active?.columns[field] === "boolean" ?
            <select aria-label={"Valeur du filtre " + (i + 1)} value={value} disabled={empty} onChange={e => change(i, { value: e.target.value })}>
              <option value="true">Vrai</option><option value="false">Faux</option>
            </select> :
            <input aria-label={"Valeur du filtre " + (i + 1)} type={active?.columns[field] === "number" ? "number" : "text"}
              step="any" value={value} maxLength={2048} placeholder="Égal à" disabled={empty} required={active?.columns[field] === "number"}
              onChange={event => change(i, { value: event.target.value })} />}
          <button type="button" className="icon-button" aria-label={"Retirer le filtre " + (i + 1)}
            onClick={() => setFilters(items => items.filter((_, n) => n !== i))}><X /></button>
          <label><input type="checkbox" checked={empty} onChange={event => change(i, { empty: event.target.checked })} /> Valeur nulle</label>
        </div>)}
        {available.length > 0 && filters.length < 16 && <button className="button" type="button"
          onClick={() => setFilters([...filters, { field: available[0][0], value: available[0][1] === "boolean" ? "true" : "", empty: false }])}>
          <Plus />Ajouter un filtre</button>}
        <p>Les applications autorisées recevront un seul chiffre. Vous fixez ici le calcul et les filtres.</p>
      </> : <>
        <fieldset className="exchange-options"><legend>Champs à recevoir</legend>
          {scalar.map(([key, kind]) => <label key={key}>
            <input type="checkbox" checked={fields.includes(key)} disabled={fields.length >= 24 && !fields.includes(key)}
              onChange={event => pick(event.target.checked ? [...fields, key] : fields.filter(field => field !== key))} />
            {key} · {kind === "number" ? "nombre" : kind === "text" ? "texte" : "oui ou non"}
          </label>)}
        </fieldset>
        <p>Chaque envoi crée une ligne. Tous les champs cochés sont obligatoires. L’application qui envoie reçoit uniquement un reçu.</p>
      </>}
      {previous && <p className="exchange-warning">Modifier le calcul ou les champs retire les autorisations existantes à la publication.</p>}
      <DraftNote review={review} />
      <Failure error={error} />
      <button className="button primary" disabled={!valid || busy}>{busy ? "Création…" : "Créer le brouillon"}</button>
    </form>
  </Dialog>;
}
