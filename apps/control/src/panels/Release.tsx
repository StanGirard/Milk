import { useState } from "react";
import { ArrowLeftRight, ArrowUpRight, CircleCheck, CircleDashed, Clock3, Eye, ShieldAlert, Users } from "lucide-react";
import type { AppDetail, Diagnostic, Problem, RevisionReview, RevisionSummary } from "../../../../packages/core/src/index.js";
import { apiSource } from "../../../../packages/core/src/api-snapshot.js";
import { agentBrief } from "./AgentCopy.js";
import { ReviewTests } from "./JobTests.js";
import { CopyLine, Dialog, Failure, Loading } from "../ui.js";
import { call, FailureResponse, useLoad } from "./api.js";
import { describe, modes } from "./exchanges/shared.js";
import { date, useMutation } from "./shared.js";

type Action = RevisionReview["actions"][number];
const access = {
  missing: "Connexion à ajouter dans Connexions", denied: "Autorisation requise", paused: "Connexion en pause",
  changed: "Action modifiée · créez un nouveau brouillon", ready: "Accès accordé", simulated: "Simulation locale",
};
const imported = {
  ready: "Accès accordé", simulated: "Simulation locale",
  missing: "Accès à demander à l’application source", changed: "Autorisation à revoir dans Échanges",
};
const jobs = {
  start: "Nouvelle tâche", restart: "Définition modifiée",
  remove: "Sera retirée", active: "Active", paused: "En pause",
};
const service = { ready: "Actif", disabled: "À activer dans Services", off: "" };

export async function loadReview(slug: string, revisionId: string, signal: AbortSignal) {
  try {
    return await call("review", { slug, revisionId }, {}, signal);
  } catch (reason) {
    // The owner may have discarded this proposal since the last view.
    if (reason instanceof FailureResponse && reason.status === 404) return null;
    throw reason;
  }
}

export function ApprovalLink({ url, admin }: { url?: string; admin: boolean }) {
  if (!url || URL.parse(url)?.origin !== location.origin) return null;
  return admin ? <a className="text-link" href={url}>Examiner la demande <ArrowUpRight /></a>
    : <CopyLine value={url} shown="Lien à envoyer à l’administrateur" label="le lien d’autorisation" />;
}

function ActionRow({ action, admin }: { action: Action; admin: boolean }) {
  const { status, fixture, name } = action;
  const ok = status === "ready" || status === "simulated";
  return <li>
    {ok ? <CircleCheck /> : <ShieldAlert className="danger" />}
    <div><strong>{name}</strong> · {access[status]}
      {fixture !== "ready" && <small>{fixture === "missing" ? "Exemple d’aperçu absent" : "Exemple d’aperçu invalide"} dans milk/fixtures.json</small>}
      {status === "denied" && <ApprovalLink url={action.approvalUrl} admin={admin} />}
    </div>
  </li>;
}

type SummaryProps = { report: RevisionReview; admin: boolean; slug: string; close?(): void };
export function ReviewSummary({ report, admin, slug, close }: SummaryProps) {
  const { preview, canPublish, actions, codeValid, state } = report;
  const stamp = preview.usedAt ?? preview.readyAt ?? preview.openedAt;
  const activity = preview.usedAt ? "Appel SDK réussi" : preview.readyAt ? "SDK chargé" :
    preview.openedAt ? "Aperçu interactif ouvert" : "Aperçu interactif à ouvrir";
  const disabled = report.email === "disabled" || report.storage === "disabled";
  function verdict(tests = "") {
    if (state === "live") return null;
    const warnings = [
      tests,
      disabled && "service à activer",
      report.jobs.some(job => job.status === "paused") && "horaire en pause",
      report.diagnostics.some(d => d.severity === "warning") && "avertissement dans le code",
      (actions.some(a => a.fixture !== "ready") || report.exchanges?.some(e => e.fixture !== "ready")) && "exemples à vérifier",
    ].filter(Boolean);
    const blocked = !canPublish || state === "outdated";
    const style = blocked ? "blocked" : warnings.length ? "warning" : "valid";
    const label = state === "outdated" ? "Brouillon obsolète" : blocked ? "Publication bloquée" :
      report.canApprove ? "Publication possible" : "À valider par le propriétaire";
    return <div>
      <strong className={"review-verdict " + style} role="status">
        {style === "valid" ? <CircleCheck /> : <ShieldAlert />}
        {blocked ? label : [label, ...warnings].join(" · ")}
      </strong>
      {!blocked && <p className="approval-note">Contrôles obligatoires réussis. {report.canApprove
        ? "Votre confirmation est nécessaire pour mettre cette version en ligne."
        : "Seul le propriétaire peut confirmer la mise en ligne."}</p>}
    </div>;
  }
  return <div className="review-summary">
    {state === "draft" && report.jobs.some(job => job.after)
      ? <ReviewTests key={report.revisionId} slug={slug} revisionId={report.revisionId}
          version={report.version} close={close} verdict={verdict} />
      : verdict()}
    <ul className="review-list">
      {state === "draft" && <li><Eye /><div>{activity}{stamp && <small>{date(stamp)}</small>}
        <small>Vérifiez le parcours dans l’aperçu. Les appels externes y sont simulés.</small></div></li>}
      {!codeValid && <li><ShieldAlert className="danger" />Corrigez les erreurs de l’analyse statique.</li>}
      {actions.map(a => <ActionRow key={a.name} action={a} admin={admin} />)}
      {report.exchanges?.map(({ name, definition, status, fixture }) => <li key={"import-" + name}>
        {status === "ready" || status === "simulated" ? <ArrowLeftRight /> : <ShieldAlert className="danger" />}
        <div><strong>{name}</strong> · {imported[status]}
          <small>{definition.type === "metric" ? "Indicateur" : "Envoi de données"} · {definition.operation} · {modes(definition)}</small>
          {definition.type === "insert" && <small>Champs transmis · {Object.keys(definition.fields).join(", ")}</small>}
          {fixture !== "ready" && <small>{fixture === "missing" ? "Exemple absent" : "Exemple invalide"} · ajoutez une réponse de test dans Échanges.</small>}
        </div>
      </li>)}
      {Object.entries(report.exports ?? {}).map(([name, operation]) => <li key={"export-" + name}>
        <ArrowLeftRight /><div><strong>{name}</strong> · {operation.type === "metric" ? "Indicateur à partager" : "Réception de données"}
          <small>{describe(operation)}</small>
          <small>Autorisez chaque application dans Échanges. Modifier l’opération retire les accès existants.</small></div>
      </li>)}
      {(["email", "storage"] as const).map(key => report[key] === "off" ? null :
        <li key={key}>{report[key] === "ready" ? <CircleCheck /> : <CircleDashed />}
          <div>{key === "email" ? "Resend" : "Stockage"} · {service[report[key]]}</div></li>)}
      {report.jobs.map(({ name, status, before, after }) => <li key={name}>
        <Clock3 /><div><strong>{name}</strong> · {jobs[status]}
          {status === "paused" && <small>L’horaire restera en pause après publication.</small>}
          {after?.action.type === "stripe_balance" && <small>
            Solde Stripe · {after.action.currency.toUpperCase()} via {after.action.api} · montant dans {after.action.amountColumn}
          </small>}
          {after?.action.type === "api_snapshot" && <small>{after.action.method} · {after.action.api} vers {Object.keys(after.action.fields).join(", ")}{after.action.method === "POST" && " · Peut modifier des données chez le fournisseur"}</small>}
          {after?.action.type === "script" && <>
            <small>JavaScript · {after.action.source?.type === "rows" ? "Lecture de " + after.action.source.table :
              after.action.source?.type === "api" ? after.action.source.method + " · " + after.action.source.api : "Calcul autonome"}
              {apiSource(after.action)?.method === "POST" && " · Peut modifier des données chez le fournisseur"}</small>
            <details><summary>Lire le script</summary><pre>{after.action.code}</pre></details>
          </>}
          {after?.action.type === "app_snapshot" && <small>Indicateur partagé · {after.action.app} dans {after.action.column}</small>}
          {after && <small>{after.cron} · {after.timezone ?? "UTC"} · {after.action.table}</small>}
          {status === "restart" && before && after && <details>
            <summary>Comparer la tâche</summary>
            <strong>En ligne</strong><pre>{JSON.stringify(before, null, 2)}</pre>
            <strong>Après publication</strong><pre>{JSON.stringify(after, null, 2)}</pre>
          </details>}
        </div></li>)}
    </ul>
  </div>;
}

export function Repair({ app, id, diagnostics = [], problems = [] }: {
  app: AppDetail; id: string; diagnostics?: Diagnostic[]; problems?: Problem[];
}) {
  const incidents = problems.filter(problem => problem.revisionId === id).length;
  if (!diagnostics.length && !incidents) return null;
  const draft = app.revisions.some(r => r.id === id && r.preview && r.baseVersion === app.version);
  if (!draft && id !== app.revisionId) return null;
  const body = agentBrief({ slug: app.slug, revision: id, version: app.version, draft, diagnostics, incidents });
  return <CopyLine value={body} shown="Consigne de correction pour l’agent" label="la consigne de correction" />;
}

type ReleaseProps = {
  app: AppDetail; revision: RevisionSummary; admin: boolean; done(text: string): void;
};
export function Release(props: ReleaseProps) {
  const [open, setOpen] = useState(false);
  const preview = props.revision.preview;
  const label = preview ? "Publier" : "Restaurer";
  return <>
    <button className={preview ? "button primary" : "button"} onClick={() => setOpen(true)}>{label}</button>
    {open && <Confirmation {...props} label={label} close={() => setOpen(false)} />}
  </>;
}

function Confirmation({ app, revision, admin, done, close, label }: ReleaseProps & { close(): void; label: string }) {
  const { busy, run, error } = useMutation();
  const [auto, setAuto] = useState(true);
  const [confirmPost, setConfirmPost] = useState(false);
  const [conflict, setConflict] = useState(false);
  const report = useLoad(async signal => {
    const [review, visitors] = await Promise.all([
      loadReview(app.slug, revision.id, signal),
      app.version ? call("publicAccess", { slug: app.slug }, {}, signal) : undefined,
    ]);
    return { review, visitors };
  });
  const result = report.data?.review;
  const visitors = report.data?.visitors;
  const matches = !conflict && (!visitors || visitors.version === app.version && visitors.revisionId === app.revisionId) &&
    result && result.revisionId === revision.id && result.version === app.version &&
    result.baseVersion === revision.baseVersion && (revision.preview
      ? result.state === "draft" && result.baseVersion === app.version
      : result.state === "history");
  const ready = matches && result.canPublish && result.canApprove;
  const changed = result?.jobs.filter(job => job.after && (job.status === "start" || job.status === "restart")) ?? [];
  const posts = changed.filter(job => apiSource(job.after!.action)?.method === "POST");
  const updates = changed.filter(job => job.after?.action.type === "update");
  return <Dialog title={revision.preview ? "Publier la v" + (app.version + 1) + " ?" : "Restaurer cette révision ?"}
    close={close} busy={busy}>
    <p>{revision.preview ? "Brouillon" : "Révision"} <code>{revision.id}</code></p>
    {result === undefined ? <Loading error={report.error} retry={report.retry} /> : !matches
      ? <div className="review-effects">
          <p role={error ? undefined : "alert"}>La version ou ses conditions de publication ont changé. Examinez à nouveau les versions avant de confirmer.</p>
          <a className="text-link" href={"/studio/" + encodeURIComponent(app.slug)}>Réexaminer les versions</a>
        </div>
      : <>
        <div className="review-effects">
          <p>{revision.preview
            ? (app.version ? "Ce brouillon remplacera la v" + app.version + ". " : "Première publication. ") +
              "Les données de test resteront séparées des données en ligne."
            : "Le code de cette révision remplacera la v" + app.version + ". Les données en ligne garderont leur état actuel."}</p>
          <p className="review-audience"><Users /> {result.audience} membre{result.audience !== 1 ? "s" : ""} de l’équipe
            {result.organization ? " · toute l’organisation, y compris les futurs membres" : " · accès individuel"}</p>
          {visitors?.shareId && <p className="callout">{visitors.passwordProtected
            ? "Les visiteurs conserveront l’accès avec le même mot de passe."
            : "Cette version sera visible sans compte Milk. L’application est publique."}</p>}
          {!!result.otherDrafts && <p className="callout">{result.otherDrafts === 1 ? "Un autre brouillon deviendra obsolète." :
            result.otherDrafts + " autres brouillons deviendront obsolètes."}</p>}
        </div>
        <ReviewSummary report={result} admin={admin} slug={app.slug} close={close} />
        {changed.length > 0 && (revision.preview ? <fieldset className="release-schedules" disabled={busy}>
          <legend>Après publication</legend>
          {updates.length < changed.length && <>
            <label><input type="checkbox" checked={auto} onChange={event => {
              setAuto(event.currentTarget.checked);
              setConfirmPost(false);
            }} />Activer les nouvelles tâches et reprendre les tâches modifiées</label>
            <small>{auto ? "Premier lancement à la prochaine échéance." : "Les tâches nouvelles ou modifiées resteront en pause."}
              {" "}Les pauses existantes sont conservées.</small>
          </>}
          {posts.length > 0 && auto && <>
            <label><input type="checkbox" checked={confirmPost} onChange={event => setConfirmPost(event.currentTarget.checked)} />
              Autoriser aussi les requêtes POST de {posts.map(job => job.name).join(", ")}</label>
            <small>Ces appels peuvent modifier des données chez le fournisseur. Sans confirmation, ils resteront en pause.</small>
          </>}
          {updates.length > 0 && <small>Les mises à jour de lignes existantes sont à activer dans Tâches après vérification.</small>}
        </fieldset> : <p className="callout">Les tâches nouvelles ou modifiées seront en pause après restauration.</p>)}
        {!!result.changes.length && <ul className="changes">{result.changes.map((change, i) =>
          <li key={i} className={change.startsWith("-") ? "danger" : ""}><code>{change}</code></li>)}</ul>}
        {!result.codeValid && <Repair app={app} id={revision.id} diagnostics={result.diagnostics} />}
      </>}
    <Failure error={error} />
    <div className="actions">
      <button className="button" data-autofocus disabled={busy} onClick={close}>Annuler</button>
      {result && !ready && matches && <button className="button" onClick={report.retry}>Revérifier</button>}
      <button className="button primary" disabled={!ready || busy} onClick={() => run(async () => {
        const policy = !revision.preview || !auto ? "paused" : confirmPost ? "confirm-post" : "auto";
        const active = await call(revision.preview ? "promote" : "rollback", { revisionId: revision.id },
          { version: app.version, expectedShareId: visitors?.shareId ?? null }, undefined, { "X-Milk-Schedules": policy }).catch(reason => {
            if (reason instanceof FailureResponse && [403, 404, 409].includes(reason.status)) setConflict(true);
            throw reason;
          });
        const paused = active.schedules?.filter(job => !job.enabled && job.reason !== "removed").map(job => job.name);
        const running = active.schedules?.filter(job => job.enabled).length;
        const summary = active.schedules?.length
          ? (running ? " " + running + (running === 1 ? " tâche active." : " tâches actives.") : "") +
            (paused?.length ? " En pause · " + paused.join(", ") + "." : "")
          : changed.length && !active.schedules ? " Vérifiez les horaires dans Tâches." : "";
        done("Version " + active.version + " en ligne." + summary);
        close();
      })}>{busy ? "Un instant…" : label}</button>
    </div>
  </Dialog>;
}
