import { lazy, Suspense, useRef, useState, type FormEvent } from "react";
import { CalendarClock, FlaskConical, Pencil } from "lucide-react";
import { identifier, type JobStatus, type RevisionReview } from "../../../../packages/core/src/index.js";
import { Dialog, Failure, Loading } from "../ui.js";
import { call, FailureResponse, useLoad } from "./api.js";
import { makeDraft, Source, type DraftProps, workingId } from "./Draft.js";
import { useMutation } from "./shared.js";
import { get, JobFormError, jobFromForm, simulateJob } from "./job-draft.js";
import { JobAction } from "./JobAction.js";
import { ApiJobFields } from "./ApiJobFields.js";
import { JobClock } from "./JobClock.js";
import "./job-editor.css";

const ScriptJobFields = lazy(() => import("./ScriptJobFields.js").then(m => ({ default: m.ScriptJobFields })));
type Props = DraftProps & { close(): void; current?: JobStatus; synchronization?: boolean; script?: boolean };
export type EditorState = Props & { mutation: ReturnType<typeof useMutation>; changed(): void };

type Simulation = ReturnType<typeof simulateJob>;

function Result({ simulation }: { simulation: Simulation }) {
  const { when, timezone, operation, count, table, result } = simulation;
  const external = operation === "api_snapshot" || operation === "app_snapshot" || operation === "stripe_balance";
  return <section className="job-simulation" role="status" aria-label="Résultat de la simulation">
    <strong><FlaskConical />Simulation locale</strong>
    <small>Prochaine échéance théorique · {when} ({timezone})</small>
    <p>{operation === "update" ? count + (count === 1 ? " ligne à modifier" : " lignes à modifier") :
      "Une ligne à ajouter"} dans <code>{table}</code></p>
    {!!count && <dl>{Object.entries(result).map(([field, value]) => <div key={field}>
      <dt>{field}</dt><dd>{value === "" ? "Texte vide" : String(value)}</dd>
    </div>)}</dl>}
    <small>{external ? "Valeur fictive. Aucun service contacté." :
      "Chaque table contient trois lignes fictives. Les nombres sont 10, 20 et 30, les textes « Exemple 1 » à « Exemple 3 » et les booléens vrai, faux, vrai."}
      {" "}Aucune donnée lue ou enregistrée.</small>
  </section>;
}

function Fields({ app, drafted, current, close, review, mutation, changed }: EditorState & { review: RevisionReview }) {
  const { busy, run, error } = mutation;
  const [hint, setHint] = useState("");
  const [simulation, setSimulation] = useState<Simulation>();
  const [table, setTable] = useState(current?.definition.action.table ?? "");
  const [editAction, setEditAction] = useState(!current);
  const tables = Object.fromEntries(Object.entries(review.schema?.tables ?? {}).filter(([, t]) => t.visibility !== "personal"));
  const targets = Object.entries(tables).filter(([, t]) => Object.keys(t.columns).length);

  function process(formElement: HTMLFormElement, test: boolean) {
    if (!formElement.reportValidity()) return;
    const form = new FormData(formElement);
    const name = get(form, "name");
    setHint("");
    try {
      if (!identifier.safeParse(name).success || name === "constructor" || name === "prototype") {
        throw new JobFormError("Choisissez un nom de tâche en minuscules commençant par une lettre.");
      }
      const jobs = review.jobs.filter(j => j.after);
      if (!current && jobs.some(job => job.name === name)) throw new JobFormError("Ce nom de tâche existe déjà. Modifiez la tâche existante ou choisissez un autre nom.");
      if (!current && jobs.length >= 12) throw new JobFormError("Cette version contient déjà douze tâches.");
      const definition = jobFromForm(form, tables, current?.definition);
      if (test) {
        setSimulation(simulateJob(definition, tables));
        requestAnimationFrame(() => formElement.querySelector(".job-simulation")?.scrollIntoView({ block: "nearest" }));
        return;
      }
      const action = definition.action;
      void run(async () => {
        await makeDraft({ app, drafted }, form, {
          ...(action.type === "stripe_balance" && { api: action.api }), job: { name, definition },
        });
        close();
      });
    } catch (reason) {
      setHint(reason instanceof JobFormError ? reason.message : "Vérifiez la fréquence, le fuseau horaire et l’action.");
    }
  }

  if (!targets.length) return <p>Pour planifier une écriture, créez une table d’équipe ou de relevés.
    {" "}<a href="#donnees" className="text-link">Ouvrir les données</a></p>;

  function invalidate() {
    changed();
    setHint("");
    setSimulation(undefined);
  }

  return <form className="job-form" inert={busy} onChange={invalidate}
    onSubmit={event => {
      event.preventDefault();
      process(event.currentTarget, false);
    }}>
    <input type="hidden" name="base" value={review.revisionId} />
    <label>Nom de la tâche
      <input name="name" required autoFocus={!current} pattern="[a-z][a-z0-9_]*" maxLength={63}
        defaultValue={current?.name} readOnly={!!current} placeholder="rapport_quotidien" autoCapitalize="none" spellCheck={false} />
    </label>
    <JobClock current={current} />
    {current && <div className="job-edit-action">
      <small>{editAction ? "Vous pouvez modifier la destination et les valeurs." : <>L’action sur <code>{table}</code> sera conservée.</>}</small>
      <button type="button" className="button" onClick={() => {
        setTable(current.definition.action.table);
        setEditAction(!editAction);
        setHint("");
        setSimulation(undefined);
      }}><Pencil />{editAction ? "Rétablir l’action" : "Modifier l’action"}</button>
    </div>}
    {editAction && <>
      <label>Table de destination
        <select name="table" required value={table} onChange={event => setTable(event.target.value)}>
          <option value="">Choisir une table…</option>
          {targets.map(([key, target]) =>
            <option key={key} value={key}>{key}{target.visibility === "report" && " · Relevés"}</option>)}
        </select>
      </label>
      {!targets.some(([, t]) => t.visibility === "report") &&
        <small>Pour conserver un solde Stripe ou un indicateur partagé, choisissez « Relevés internes »
          à la <a href="#donnees" className="text-link">création de la table</a>.</small>}
      {table && <JobAction key={table} table={table} tables={tables} slug={app.slug} exchanges={review.exchanges ?? []} changed={invalidate}
        current={current?.definition.action.table === table ? current.definition.action : undefined} />}
    </>}
    <small>Le nouveau brouillon repart des exemples du projet. Le propriétaire pourra choisir les tâches à planifier au moment de publier.</small>
    {simulation && <Result simulation={simulation} />}
    <Failure error={hint || error} />
    <div className="job-controls">
      <button className="button" type="button" disabled={busy || !table}
        onClick={event => process(event.currentTarget.form!, true)}><FlaskConical />Simuler la tâche</button>
      <button className="button primary" disabled={busy}>{busy ? "Création…" : "Créer le brouillon"}</button>
    </div>
  </form>;
}

function RevisionFields(props: EditorState & { revisionId: string }) {
  const { app, revisionId } = props;
  const { data, error, retry } = useLoad(async signal => {
    const review = app.review?.revisionId === revisionId ? app.review :
      await call("review", { slug: app.slug, revisionId }, {}, signal);
    if (review.revisionId !== revisionId || review.version !== app.version ||
        (review.state !== "draft" && review.state !== "live")) throw new FailureResponse(409);
    return review;
  });
  if (!data) return <Loading error={error} retry={retry} />;
  if (props.script) return <Suspense fallback={<small>Ouverture de l’éditeur…</small>}>
    <ScriptJobFields {...props} review={data} />
  </Suspense>;
  return props.synchronization ? <ApiJobFields {...props} review={data} /> : <Fields {...props} review={data} />;
}

export function JobEditor(props: Props) {
  const { app, close, current } = props;
  const [revisionId, setRevisionId] = useState(workingId(app));
  const dirty = useRef(false);
  const mutation = useMutation();
  function choose(event: FormEvent<HTMLDivElement>) {
    if (!(event.target instanceof HTMLSelectElement) || event.target.name !== "base" || event.target.value === revisionId) return;
    if (dirty.current && !window.confirm("Changer de version effacera les champs de la tâche en cours. Continuer ?")) {
      event.target.value = revisionId;
      return;
    }
    dirty.current = false;
    setRevisionId(event.target.value);
  }
  return <Dialog title={current ? "Modifier la tâche" : props.script ? "Script JavaScript" : props.synchronization ? "Synchroniser une API" : "Nouvelle tâche"} close={close} busy={mutation.busy}>
    {current ? <small className="job-origin"><CalendarClock />
      {app.review?.state === "draft" ? "Brouillon · " + revisionId.slice(0, 8) : "Version en ligne · v" + app.version}
    </small> : <div className="job-origin" onChange={choose} inert={mutation.busy}><Source app={app} /></div>}
    <RevisionFields key={revisionId} {...props} revisionId={revisionId} mutation={mutation} changed={() => { dirty.current = true; }} />
  </Dialog>;
}
