import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, FlaskConical, Plus, Trash2 } from "lucide-react";
import { ScriptExampleSchema, type ApiCall, type RevisionReview } from "../../../../packages/core/src/index.js";
import { inspectScript } from "../../../../packages/core/src/api-snapshot.js";
import { hasArchiveCredential } from "../../../../packages/core/src/credential.js";
import { Failure, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { Parameters, useStepTitle } from "./ApiJobFields.js";
import { makeDraft } from "./Draft.js";
import { JobClock } from "./JobClock.js";
import type { EditorState } from "./JobEditor.js";
import { get, JobFormError, type Columns } from "./job-draft.js";
import { describeResult } from "./job-results.js";
import { buildScript, fromSnapshot, inferred, readCode, scriptSource, snapshotExample, starter, type Source } from "./script-job.js";

const types = { number: "Nombre", text: "Texte", boolean: "Vrai ou faux", json: "JSON" };
const input = { autoComplete: "off", autoCapitalize: "none", spellCheck: false, autoCorrect: "off" } as const;

function OutputColumns({ fields }: { fields: Columns }) {
  const [values, set] = useState(() => Object.entries(fields).map(([field, type], id) => ({ field, type, id })));
  const next = useRef(values.length);
  return <section className="sync-fields">
    <strong>Colonnes renvoyées par le script</strong>
    {values.map(({ field, type, id }, index) => <div key={id} className="script-pair">
      <label>Colonne
        <input {...input} required name="column" maxLength={63} pattern="[a-z][a-z0-9_]*" defaultValue={field} placeholder="total" />
      </label>
      <label>Type
        <select name="type" defaultValue={type}>
          {Object.entries(types).map(([key, title]) => <option value={key} key={key}>{title}</option>)}
        </select>
      </label>
      {values.length > 1 && <button className="icon-button danger" type="button" aria-label={"Retirer la colonne " + (index + 1)}
        onClick={() => set(values.filter(row => row.id !== id))}><Trash2 /></button>}
    </div>)}
    {values.length < 24 && <button className="text-link" type="button"
      onClick={() => set([...values, { id: next.current++, field: "", type: "number" }])}>
      <Plus size={16} /> Ajouter une colonne
    </button>}
  </section>;
}

export function ScriptJobFields({ app, drafted, current, review, close, mutation, changed }: EditorState & { review: RevisionReview }) {
  const action = current?.definition.action;
  const snapshot = action?.type === "api_snapshot" ? action : undefined;
  const previous = snapshot ? fromSnapshot(snapshot) : action?.type === "script" ? action : undefined;
  const from = previous?.source;
  const sourceRows = from?.type === "rows" ? from : undefined;
  const previousApi = from?.type === "api" ? from : undefined;
  const tables = review.schema?.tables ?? {};
  const available = Object.entries(tables).filter(([, t]) => t.visibility !== "personal");
  const reports = available.filter(([, t]) => t.visibility === "report" && Object.keys(t.columns).length);
  const settings = useRef<HTMLFormElement>(null);
  const [step, show] = useState(0);
  const title = useStepTitle(step);
  const [kind, select] = useState<string>(from?.type ?? "none");
  const [table, choose] = useState(sourceRows?.table ?? available[0]?.[0] ?? "");
  const [selected, pick] = useState(previousApi?.api);
  const [source, prepare] = useState<Source>();
  const [code, edit] = useState(previous?.code ?? "");
  const [example, setExample] = useState("");
  const [target, setTarget] = useState(previous?.table ?? "");
  const [result, setResult] = useState<ApiCall["input"]>();
  const output = useRef<HTMLDivElement>(null);
  const [hint, warn] = useState("");
  const { busy, run, error } = mutation;
  useEffect(() => {
    if (busy || step !== 1) return;
    if (hint || error || result) output.current?.scrollIntoView({ block: "nearest" });
  }, [busy, step, result, hint, error]);
  const { data, error: loadError, retry } = useLoad(signal => call("appConfig", { slug: app.slug }, {}, signal));
  const actions = (data?.actions ?? []).filter(a => a.enabled && a.execution && ["GET", "POST"].includes(a.method))
    .sort((a, b) => Number(b.authorized) - Number(a.authorized));
  const operation = selected ? actions.find(a => a.name === selected) : actions[0];
  const initial = useRef(previous?.code !== undefined);
  // PostgreSQL JSON object key order is not the author’s field order.
  // Keep the original projection stable when editing a running script.
  const projected = sourceRows?.table === table ? sourceRows.columns : [];
  const columns = table && tables[table] ? [...new Set([...projected,
    ...Object.keys(tables[table].columns).sort(), "created_at"])] : [];

  function go(index: number) {
    warn("");
    show(index);
  }
  function simulate() {
    const timezone = get(new FormData(settings.current!), "timezone").trim();
    let value;
    if (source) {
      try { value = JSON.parse(example); }
      catch { throw new JobFormError("Vérifiez la syntaxe du JSON d’exemple."); }
      if (hasArchiveCredential("example.json", example)) throw new JobFormError("Utilisez des données fictives sans clé ni secret.");
    }
    const input = ScriptExampleSchema.safeParse({ code, timezone,
      ...(source?.type === "rows" ? { rows: value } : source ? { data: value } : {}) });
    if (!input.success) throw new JobFormError("Utilisez au maximum 32 Kio de JSON et une liste d’objets pour les lignes.");
    void run(async () => {
      const response = await call("scriptExample", { slug: app.slug }, input.data);
      if (response.ok) setResult(response.values);
      else warn(response.error === "JOB_INPUT" ? "Vérifiez le fuseau et utilisez un exemple sans données sensibles." : describeResult(response));
    });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    warn("");
    const form = new FormData(event.currentTarget);
    try {
      if (step === 0) {
        const next = scriptSource(form, operation);
        const template = starter(next, tables);
        if (!initial.current) edit(template.code);
        if (!example || JSON.stringify(next) !== JSON.stringify(source)) {
          setExample(snapshot && next?.type === "api" && next.api === snapshot.api ?
            snapshotExample(snapshot, tables[snapshot.table].columns) : template.example);
        }
        prepare(next);
        go(1);
      } else if (step === 1) {
        readCode(code);
        if ((event.nativeEvent as SubmitEvent).submitter?.getAttribute("name") === "simulate") simulate();
        else go(2);
      } else {
        const base = new FormData(settings.current!);
        const change = buildScript(form, base, code, source, review, current);
        void run(async () => {
          await makeDraft({ app, drafted }, base, change);
          close();
        });
      }
    } catch (reason) {
      warn(reason instanceof JobFormError ? reason.message : "Vérifiez le code, la source et le résultat attendu.");
    }
  }
  const fields = result ? inferred(result) : { total: "number" as const };
  const existing = target && tables[target];
  const mismatch = existing && result && "error" in inspectScript(existing.columns, result);
  const errors = <Failure error={hint || error} />;
  const formProps = { onSubmit: submit, className: "job-form sync-form script-form", inert: busy, onChange: () => {
    changed(); warn(""); if (step < 2) setResult(undefined);
  } };
  const next = <button className="button primary">Continuer <ArrowRight /></button>;
  const back = <button type="button" className="button" onClick={() => go(step - 1)}><ArrowLeft /> Retour</button>;
  return <>
    <ol className="sync-progress" ref={title} aria-label="Étapes du script" tabIndex={-1}>
      {["Source", "Script", "Résultat"].map((label, index) => <li key={label} aria-current={step === index ? "step" : undefined}>
        <span>{step > index ? <Check size={14} /> : index + 1}</span> {label}</li>)}
    </ol>
    <form {...formProps} ref={settings} hidden={step !== 0}>
      <input type="hidden" name="base" value={review.revisionId} />
      {snapshot && <small className="script-intro">Milk reprend la requête, les champs et l’horaire de cette tâche.
        Vous pourrez tester le nouveau calcul dans un brouillon.</small>}
      <label>Nom de la tâche
        <input {...input} required name="name" pattern="[a-z][a-z0-9_]*" readOnly={!!current} maxLength={63}
          defaultValue={current?.name ?? "rapport_du_jour"} />
      </label>
      <label>Source du script
        <select name="kind" value={kind} onChange={event => select(event.target.value)}>
          <option value="none">Sans source · Calcul autonome</option>
          <option value="rows" disabled={!available.length}>Table de l’app</option>
          <option value="api">API autorisée</option>
        </select>
      </label>
      {kind === "rows" && table && <>
        <div className="job-pair">
          <label>Table à lire
            <select name="from" required value={table} onChange={event => choose(event.target.value)}>
              {available.map(([name]) => <option key={name}>{name}</option>)}
            </select>
          </label>
          <label>Lignes les plus récentes
            <input name="maxRows" type="number" required min={1} max={500} defaultValue={sourceRows?.limit ?? 100} />
          </label>
        </div>
        <fieldset className="script-sources" key={table}>
          <legend>Colonnes à lire</legend>
          {columns.map((key, index) => <label key={key}>
            <input type="checkbox" name="fields" value={key} defaultChecked={sourceRows?.table === table ?
              sourceRows.columns.includes(key) : key !== "created_at" && index < 3} />{key}
          </label>)}
        </fieldset>
        <small>Jusqu’à 500 lignes et 1 Mio par exécution. Les tables personnelles sont exclues.</small>
      </>}
      {kind === "api" && (!data ? <Loading error={loadError} retry={retry} /> : actions.length ? <>
        <label>API autorisée pour les tâches
          <select required value={operation?.name ?? ""} onChange={event => pick(event.target.value)}>
            {!operation && <option value="">Choisir une API</option>}
            {actions.map(a => <option key={a.name} value={a.name}>{a.label} · {a.method} · {a.name}</option>)}
          </select>
        </label>
        {operation && <Parameters key={operation.name} source={operation} current={operation.name === previousApi?.api ? previousApi : undefined} />}
      </> : <small>Activez l’usage « Tâches » pour une API dans les <a className="text-link" href="#api" onClick={close}>connexions de l’app</a>.</small>)}
      <JobClock current={current} />
      <small>Les tâches actives démarrent à la prochaine échéance après publication. Vous pouvez aussi lancer le script manuellement.</small>
      {step === 0 && errors}
      {(kind !== "api" || operation) && next}
    </form>
    <form {...formProps} hidden={step !== 1}>
      <div className="script-intro">
        {source?.type === "api" ? <small><code>data</code> contient le JSON de l’API <strong>{source.api}</strong>.</small> :
          source?.type === "rows" ? <small><code>rows</code> contient les lignes de <strong>{source.table}</strong> · {source.columns.join(", ")}.</small> :
            <small>Calcul autonome, sans données en entrée.</small>}
        <small><code>today</code> est la date locale, <code>now</code> l’instant UTC et <code>timezone</code> le fuseau choisi.</small>
      </div>
      <label>Code JavaScript
        <textarea {...input} dir="ltr" className="script-code" name="code" rows={7} maxLength={16384} required
          value={code} onChange={event => { edit(event.target.value); initial.current = true; }} />
        <small>Renvoyez un objet avec <code>return</code>. Exécution isolée, sans import, réseau ni clés. 300 ms de calcul et 16 Mio de mémoire.</small>
      </label>
      {source && <label>Exemple JSON fictif
        <textarea {...input} rows={4} value={example} onChange={event => setExample(event.target.value)} />
        <small>Utilisez des données fictives. Seul cet exemple est transmis au moteur de test de Milk.</small>
      </label>}
      <button className="button" name="simulate" disabled={busy}><FlaskConical />{busy ? "Calcul…" : "Tester le calcul"}</button>
      <div ref={output} hidden={!result && !hint && !error}>
        {result && <div className="job-simulation" role="status"><strong><Check />Calcul réussi</strong>
          <dl>{Object.entries(result).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{JSON.stringify(value).slice(0, 160)}</dd></div>)}</dl>
          <small>Aucune API appelée, aucune donnée enregistrée.</small>
        </div>}
        {step === 1 && errors}
      </div>
      <div className="job-controls">{back}{next}</div>
    </form>
    <form {...formProps} hidden={step !== 2}>
      <label>Table de destination
        <select name="target" value={target} onChange={event => setTarget(event.target.value)}>
          <option value="">Créer une table de relevés</option>
          {reports.map(([name]) => <option key={name}>{name}</option>)}
        </select>
      </label>
      {existing ? <>
        <div className="api-tags">{Object.entries(existing.columns).map(([name, type]) =>
          <code key={name}>{name} · {types[type]}</code>)}</div>
        {mismatch && <small className="api-warning">Le résultat de l’exemple ne correspond pas à ces colonnes. Vérifiez le nom et le type de chaque valeur.</small>}
      </> : <>
        <label>Nom de la table
          <input {...input} name="table" required maxLength={63} pattern="[a-z][a-z0-9_]*" defaultValue="releves_script" />
        </label>
        {result && <small>Colonnes proposées d’après le résultat du test.</small>}
        <OutputColumns key={JSON.stringify(fields)} fields={fields} />
      </>}
      <small>Chaque exécution réussie ajoutera un relevé de 64 Kio maximum. Les membres de l’app pourront le lire.
        Vous pourrez tester la tâche sur le brouillon avant publication.</small>
      {step === 2 && errors}
      <div className="job-controls">{back}<button className="button primary" disabled={busy}>{busy ? "Création…" : "Créer le brouillon"}</button></div>
    </form>
  </>;
}
