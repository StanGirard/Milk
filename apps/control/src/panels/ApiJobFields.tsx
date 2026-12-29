import { lazy, Suspense, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, CalendarClock, Check, Plus, Trash2 } from "lucide-react";
import { type ApiSnapshot, type RevisionReview } from "../../../../packages/core/src/index.js";
import { timeNames } from "../../../../packages/core/src/api-snapshot.js";
import { Failure, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { makeDraft } from "./Draft.js";
import { readMapping, readRequest, syncJob, type Mapping, type Operation, type Request } from "./api-job.js";
import { JobClock } from "./JobClock.js";
import type { EditorState } from "./JobEditor.js";
import { JobFormError, simulateJob, type Columns, type Tables } from "./job-draft.js";

const IntegrationEditor = lazy(() => import("./IntegrationEditor.js").then(m => ({ default: m.IntegrationEditor })));
type Props = EditorState & { review: RevisionReview };
const asJson = (value: unknown) => value === undefined ? "" : JSON.stringify(value, null, 2);
const types = { number: "Nombre", text: "Texte", boolean: "Vrai ou faux", json: "JSON" };
const input = { autoCapitalize: "none", autoComplete: "off", spellCheck: false } as const;

// Move focus as soon as the new step exists. A later animation frame could
// scroll the dialog out from under a pointer already on the next field.
export function useStepTitle(step: number) {
  const title = useRef<HTMLOListElement>(null);
  const previous = useRef(step);
  useLayoutEffect(() => {
    if (previous.current === step) return;
    previous.current = step;
    title.current?.focus({ preventScroll: true });
    title.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [step]);
  return title;
}

export function Parameters({ source, current }: { source: Operation; current?: Request }) {
  const values = current?.input;
  return <>
    {!source.authorized && <small className="api-warning">Vous pourrez enregistrer un brouillon. Un administrateur devra autoriser cette action avant la publication.</small>}
    {source.mcpTool ? <label>Appel MCP (JSON)
      <textarea required name="input" {...input} rows={8} defaultValue={asJson(values ?? {
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: source.mcpTool, arguments: {} },
      })} />
      <small>Complétez <code>params.arguments</code> pour l’outil <code>{source.mcpTool}</code>.
        Le résultat est accessible dans <code>result.structuredContent</code> ou <code>result.content</code>.</small>
    </label> : source.dynamic ? <>
      <label>Chemin de l’API
        <input required name="path" {...input} placeholder={source.method === "GET" ? "/v1/stats" : "/graphql"}
          maxLength={512} defaultValue={String(values?.path ?? "")} />
      </label>
      <label>Paramètres d’URL (JSON)
        <textarea name="query" {...input} rows={2} placeholder={'{ "depuis": "{{hour_ago}}" }'} defaultValue={asJson(values?.query)} />
      </label>
      {source.method === "POST" && <label>Corps de la requête (JSON)
        <textarea name="body" {...input} rows={4} placeholder={'{ "query": "query { issues { nodes { id } } }" }'} defaultValue={asJson(values?.body)} />
      </label>}
    </> : source.fields.length ? <label>Paramètres (JSON)
      <textarea name="input" {...input} rows={4} defaultValue={asJson(values)} placeholder="{}" />
      <small>Champs autorisés · {source.fields.join(", ")}</small>
    </label> : <small>Aucun paramètre nécessaire. Milk utilise le chemin de la connexion.</small>}
    <details>
      <summary>Dates mises à jour à chaque exécution</summary>
      <p>Pour la dernière heure, utilisez <code>{"{{hour_ago}}"}</code> et <code>{"{{now}}"}</code> au format ISO en UTC.
        Les dates de calendrier suivent le fuseau de la tâche.</p>
      <div className="api-tags">{timeNames.map(name => <code key={name}>{"{{" + name + "}}"}</code>)}</div>
    </details>
    <small>Ces paramètres seront visibles dans le projet. Gardez les clés dans Variables et secrets.</small>
    {source.method === "POST" && <small className="api-warning">Une requête POST peut modifier des données. Utilisez une clé en lecture seule et vérifiez la requête.</small>}
  </>;
}

function Pairs({ columns, current }: { columns?: Columns; current?: ApiSnapshot }) {
  const [rows, update] = useState(() => Object.entries(current?.fields ?? { "": "" }).map(([column, path], id) => ({ column, path, id })));
  const next = useRef(rows.length);
  const names = Object.keys(columns ?? {});
  return <section className="sync-fields">
    <strong>Valeurs à conserver</strong>
    <small>Suivez le JSON avec des points. Par exemple <code>data.total</code>, <code>items.0.nom</code> ou <code>items.length</code>.
      Utilisez <code>$</code> pour la réponse entière.</small>
    {rows.map(({ column, path, id }, index) => <div key={id} className="sync-pair">
      <label>Chemin JSON
        <input {...input} name="source" required maxLength={256} placeholder="data.total" defaultValue={path} />
      </label>
      {columns ? <label>Colonne
        <select name="column" required defaultValue={column || names[index]}>
          {names.map(name => <option key={name} value={name}>{name} · {types[columns[name]]}</option>)}
        </select>
      </label> : <>
        <label>Colonne
          <input {...input} name="column" required maxLength={63} placeholder="total" pattern="[a-z][a-z0-9_]*" />
        </label>
        <label>Type
          <select name="type">
            {Object.entries(types).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
          </select>
        </label>
      </>}
      {rows.length > 1 && <button className="icon-button danger" type="button" aria-label={"Retirer la valeur " + (index + 1)}
        onClick={() => update(rows.filter(r => r.id !== id))}><Trash2 /></button>}
    </div>)}
    {rows.length < (columns ? Math.min(names.length, 24) : 24) &&
      <button type="button" className="text-link" onClick={() => update([...rows, { column: "", path: "", id: next.current++ }])}>
        <Plus size={16} /> Ajouter une valeur
      </button>}
  </section>;
}

function Destination({ tables, current, api }: { tables: Tables; current?: ApiSnapshot; api: string }) {
  const [target, choose] = useState(current?.table ?? "");
  const available = Object.entries(tables).filter(([, value]) => value.visibility === "report" && Object.keys(value.columns).length);
  return <>
    <label>Table de destination
      <select name="target" value={target} onChange={event => choose(event.target.value)}>
        <option value="">Créer une table de relevés</option>
        {available.map(([name]) => <option key={name}>{name}</option>)}
      </select>
    </label>
    {!target && <label>Nom de la table
      <input {...input} name="table" required pattern="[a-z][a-z0-9_]*" maxLength={63} defaultValue={("releves_" + api).slice(0, 63)} />
      <small>Une ligne par exécution réussie. Seuls les membres de l’app pourront lire les relevés. La première publication démarre avec une table vide.</small>
    </label>}
    <Pairs key={target} columns={tables[target]?.columns} current={current?.table === target ? current : undefined} />
    <details>
      <summary>Vérifier sur une réponse fictive</summary>
      <label>Exemple JSON
        <textarea {...input} rows={4} name="example" maxLength={65536} placeholder={'{ "data": { "total": 42 } }'} />
      </label>
      <small>Facultatif. Cet exemple reste dans le navigateur. Les chemins et les types seront vérifiés à l’étape suivante.</small>
    </details>
  </>;
}

export function ApiJobFields({ app, review, current, close, mutation, drafted, changed }: Props) {
  const { busy, run, error } = mutation;
  const { data, error: loadError, retry } = useLoad(signal => call("appConfig", { slug: app.slug }, {}, signal), { keep: true });
  const previous = current?.definition.action.type === "api_snapshot" ? current.definition.action : undefined;
  const [step, show] = useState(0);
  const [hint, warn] = useState("");
  const [selected, select] = useState(previous?.api);
  const [adding, add] = useState(false);
  const [request, prepare] = useState<Request>();
  const [mapping, map] = useState<Mapping>();
  const [when, predict] = useState("");
  const title = useStepTitle(step);
  const tables = review.schema?.tables ?? {};
  const actions = (data?.actions ?? []).filter(a => a.enabled && a.execution && ["GET", "POST"].includes(a.method))
    .sort((a, b) => Number(b.authorized) - Number(a.authorized));
  const source = selected ? actions.find(a => a.name === selected) : actions[0];
  const go = (n: number) => {
    warn("");
    show(n);
  };
  function process(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    warn("");
    try {
      if (step === 0 && source) {
        prepare(readRequest(form, source));
        go(1);
      } else if (step === 1 && request) {
        map(readMapping(form, request, tables));
        go(2);
      } else if (step === 2 && mapping) {
        const job = syncJob(form, mapping, review, current);
        if ((event.nativeEvent as SubmitEvent).submitter?.getAttribute("name") === "simulate") {
          const preview = simulateJob(job.definition, mapping.tables);
          predict(preview.when + " · " + preview.timezone);
          return;
        }
        void run(async () => {
          await makeDraft({ app, drafted }, form, {
            job, api: mapping.action.api, ...(mapping.schemaChange && { schemaChange: mapping.schemaChange }),
          });
          close();
        });
      }
    } catch (reason) {
      warn(reason instanceof JobFormError ? reason.message : "Vérifiez la fréquence, le fuseau et les paramètres.");
    }
  }
  if (!data) return <Loading error={loadError} retry={retry} />;
  const formProps = { onSubmit: process, className: "job-form sync-form", inert: busy, onChange: () => { changed(); warn(""); predict(""); } };
  const errorLine = <Failure error={hint || error} />;
  const back = <button type="button" className="button" onClick={() => go(step - 1)}><ArrowLeft /> Retour</button>;
  const next = <button className="button primary">Continuer <ArrowRight /></button>;
  return <>
    <ol className="sync-progress" ref={title} aria-label="Étapes de synchronisation" tabIndex={-1}>
      {["Source", "Relevé", "Horaire"].map((label, index) => <li key={label} aria-current={step === index ? "step" : undefined}>
        <span>{step > index ? <Check size={14} /> : index + 1}</span> {label}</li>)}
    </ol>
    <form {...formProps} hidden={step !== 0}>
      {actions.length ? <label>API autorisée pour les tâches
        <select value={source?.name ?? ""} onChange={event => select(event.target.value)} required>
          {!source && <option value="">Choisir une autre API</option>}
          {actions.map(a => <option value={a.name} key={a.name}>{a.label} · {a.method} · {a.name}{a.authorized ? "" : " (sur demande)"}</option>)}
        </select>
      </label> : <div>
        <h3>Reliez une source de données</h3>
        <p>Choisissez une API avec les droits « Tâches uniquement » ou « Application et tâches planifiées ».
          Vous pouvez modifier une <a href="#api" className="text-link" onClick={close}>connexion existante</a>.</p>
      </div>}
      {app.role === "owner" && <button className={actions.length ? "text-link" : "button primary"} type="button" onClick={() => add(true)}>
        <Plus size={16} /> Connecter une API
      </button>}
      {source && <Parameters key={source.name} source={source} current={previous?.api === source.name ? previous : undefined} />}
      {!step && errorLine}
      {source && next}
    </form>
    {request && <form {...formProps} hidden={step !== 1}>
      <Destination key={request.api} tables={tables} current={previous} api={request.api} />
      {step === 1 && errorLine}
      <div className="job-controls">{back}{next}</div>
    </form>}
    {mapping && <form {...formProps} hidden={step !== 2}>
      <input type="hidden" name="base" value={review.revisionId} />
      <label>Nom de la tâche
        <input {...input} required maxLength={63} pattern="[a-z][a-z0-9_]*" name="name" readOnly={!!current}
          key={mapping.action.api} defaultValue={current?.name ?? ("sync_" + mapping.action.api).slice(0, 63)} />
      </label>
      <JobClock hourly current={current} />
      <div className="job-simulation">
        <strong>{mapping.action.method} · {mapping.action.api} → {mapping.action.table}</strong>
        <dl>{Object.entries(mapping.action.fields).map(([column, path]) => <div key={column}>
          <dt>{column}</dt><dd>{mapping.example ? JSON.stringify(mapping.example[column]).slice(0, 120) : path}</dd>
        </div>)}</dl>
        {mapping.example && <small>Exemple vérifié localement. Aucun appel envoyé.</small>}
        {when && <p role="status">Prochaine échéance théorique · {when}</p>}
        <button className="text-link" name="simulate"><CalendarClock size={16} /> Vérifier l’horaire</button>
      </div>
      <small>À la publication, vérifiez l’activation et le prochain passage. Un POST demande votre confirmation.</small>
      {step === 2 && errorLine}
      <div className="job-controls">{back}
        <button className="button primary" disabled={busy}>{busy ? "Création…" : "Créer le brouillon"}</button>
      </div>
    </form>}
    {adding && <Suspense fallback={<div role="status">Ouverture…</div>}>
      <IntegrationEditor provider="http" scheduled slug={app.slug} connectors={[]} close={() => add(false)}
        saved={() => { select(undefined); retry(); add(false); }} />
    </Suspense>}
  </>;
}
