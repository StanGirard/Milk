import { useState, type ReactNode } from "react";
import { CircleCheck, CircleDashed, CircleX, Clock3, FlaskConical, RefreshCw, TriangleAlert } from "lucide-react";
import type { JobDiagnostic, JobStatus, JobTest, JobTests, TestedJob } from "../../../../packages/core/src/index.js";
import { apiSource } from "../../../../packages/core/src/api-snapshot.js";
import { Dialog, Failure } from "../ui.js";
import { call, FailureResponse, useLoad } from "./api.js";
import { describeResult, describeShape } from "./job-results.js";
import { date, useMutation } from "./shared.js";
import "./job-tests.css";

const states = {
  passed: ["Test réussi", CircleCheck], failed: ["Échec du test", CircleX],
  untested: ["Non testée", CircleDashed], running: ["Test en cours", Clock3],
  stale: ["Test à refaire", RefreshCw], unknown: ["Résultat inconnu", TriangleAlert],
} as const;

export function useJobTests(slug: string, revisionId: string, version: number) {
  return useLoad(async signal => {
    const report = await call("jobTests", { slug, revisionId }, {}, signal);
    if (report.revisionId !== revisionId || report.version !== version) throw new FailureResponse(409);
    return report;
  }, { keep: true });
}

function State({ test }: { test: JobTest }) {
  const [label, Icon] = states[test.status];
  return <span className="job-state" data-status={test.status}><Icon aria-hidden="true" />{label}</span>;
}

export function JobExcerpt({ excerpt }: JobDiagnostic) {
  if (!excerpt?.length) return null;
  return <details className="job-excerpt">
    <summary>Structure reçue</summary>
    <dl>{excerpt.map(item => <div key={item.path}>
      <dt><code>{item.path}</code></dt><dd>{describeShape(item)}</dd>
    </div>)}</dl>
    <small>Extrait limité aux chemins déclarés. Les valeurs sont masquées.</small>
  </details>;
}

function Detail({ test }: { test: JobTest }) {
  if (test.status === "stale") return <small>La version ou les accès ont changé depuis le dernier test.</small>;
  if (test.status === "unknown") return <small>Vérifiez le service avant tout nouvel envoi.</small>;
  if (test.result) return <>
    <small>{describeResult(test.result)}</small>
    {!test.result.ok && <JobExcerpt excerpt={test.result.excerpt} />}
  </>;
  return null;
}

function needsAttention(tests: JobTest[]) {
  return tests.filter(test => test.status === "failed" || test.status === "unknown").length;
}

function Summary({ data: { tests }, live }: { data: JobTests; live?: boolean }) {
  const passed = tests.filter(t => t.status === "passed").length;
  const failed = needsAttention(tests);
  const running = tests.filter(t => t.status === "running").length;
  const rest = tests.length - passed - failed - running;
  return <div className="job-counts" aria-live="polite">
    <strong>{live ? "Tests manuels facultatifs" : "Tests des tâches"}</strong>
    <div>
      {!!passed && <span className="passed-total"><CircleCheck />{passed} réussi{passed > 1 ? "s" : ""}</span>}
      {!!failed && <span className="danger"><TriangleAlert />{failed} à vérifier</span>}
      {!!running && <span>{running} en cours</span>}{!!rest && !live && <span>{rest} à tester</span>}
    </div>
  </div>;
}

export function ReviewTests({ slug, revisionId, version, close, verdict }: {
  slug: string; revisionId: string; version: number; close?(): void;
  verdict(warning: string): ReactNode;
}) {
  const { data, error, retry } = useJobTests(slug, revisionId, version);
  const href = "/studio/" + encodeURIComponent(slug) + "?revision=" + encodeURIComponent(revisionId) + "#taches";
  const failed = data ? needsAttention(data.tests) : 0;
  const warning = error ? "tests indisponibles" : !data ? "lecture des tests…" :
    failed ? failed + (failed === 1 ? " tâche à vérifier" : " tâches à vérifier") :
    data.tests.some(test => test.status !== "passed") ? "tests incomplets" : "";
  return <>
    {verdict(warning)}
    <section className="review-tests" aria-label="Tests des tâches">
      {data ? <>
        <Summary data={data} />
        <ul>{data.tests.map(test => <li key={test.name}><div><strong>{test.name}</strong><State test={test} /></div>
          {test.status !== "passed" && <Detail test={test} />}
          {test.unavailable === "access" && <small>Vérifiez les autorisations de la source.</small>}
          {test.at && <small>{date(test.at)}</small>}
        </li>)}</ul>
      </> : error ? <button className="text-link" onClick={retry}>Résultats indisponibles · Réessayer</button> :
        <span role="status">Lecture des tests…</span>}
      <small>Les tests sont facultatifs. Leurs résultats ne bloquent pas la publication et ne changent aucun horaire.</small>
      <a className="text-link" href={href} onClick={close}>Ouvrir les tâches pour les tester</a>
    </section>
  </>;
}

export type Choice = { job: JobStatus; test: JobTest };
export function TestBar({ data, jobs, open, refresh, live }: {
  data: JobTests; jobs: JobStatus[]; open(items: Choice[]): void; refresh(): void; live: boolean;
}) {
  const reads = data.tests.flatMap(test => {
    const job = jobs.find(job => job.name === test.name);
    return job && test.stamp && test.target?.method !== "POST" && apiSource(job.definition.action)?.method !== "POST"
      ? [{ job, test }] : [];
  });
  return <div className="job-test-bar">
    <div><Summary data={data} live={live} /><small>Un test ne modifie pas les tables de l’app.
      {jobs.some(job => apiSource(job.definition.action) ||
        ["stripe_balance", "app_snapshot"].includes(job.definition.action.type)) && " Les appels aux services sont réels."}</small></div>
    <div>
      {reads.length > 1 && <button className="button" onClick={() => open(reads)}>
        <FlaskConical />Tester les lectures ({reads.length})</button>}
      <button className="icon-button" aria-label="Actualiser les tests" onClick={refresh}><RefreshCw /></button>
    </div>
  </div>;
}

export function TestLine({ job, test, open, latest }: Choice & { open(items: Choice[]): void; latest?: TestedJob }) {
  const sample = test.status === "passed" && latest?.test.at === test.at ? latest?.sample : undefined;
  const access = job.definition.action.type === "app_snapshot" ? "#echanges" : "#api";
  return <div className="job-check" data-status={test.status}>
    <div>
      <div className="job-check-title"><State test={test} />
        {test.at && <small>{date(test.at)}{test.durationMs !== undefined && " · " + test.durationMs + " ms"}</small>}
      </div>
      <Detail test={test} />
      {!!sample?.length && <dl className="job-sample">{sample.map(({ name, value }) =>
        <div key={name}><dt>{name}</dt><dd>{typeof value === "boolean" ? (value ? "Vrai" : "Faux") : value.toLocaleString("fr-FR", { maximumFractionDigits: 12 })}</dd></div>)}</dl>}
      {test.unavailable === "access" && <small><a className="text-link" href={access}>Vérifier l’accès de la tâche</a></small>}
      {test.unavailable === "local" && <small>Les appels externes sont désactivés dans la démo locale.</small>}
      {test.unavailable === "busy" && test.status !== "running" && <small>Exécution en cours. Actualisez les tests dans un instant.</small>}
    </div>
    {test.stamp && <button className="button" onClick={() => open([{ job, test }])}><FlaskConical />Tester la tâche</button>}
  </div>;
}

function RequestDetails({ job, test }: Choice) {
  const { action } = job.definition;
  const request = apiSource(action);
  return <section className="job-test-request">
    <strong>{job.name}</strong>
    {test.target && <>
      <code>{test.target.method} {test.target.url}</code>
      {test.target.stream && <small>Accept: application/json, text/event-stream</small>}
      {request?.input && <pre>{JSON.stringify(request.input, null, 2)}</pre>}
      {action.type === "stripe_balance" && <small>Solde Stripe · {action.currency.toUpperCase()}</small>}
    </>}
    {action.type === "app_snapshot" && <small>Lecture de l’indicateur {action.app} dans l’application source en ligne</small>}
    {action.type === "script" && <>
      {action.source?.type === "rows" && <small>Lecture de {action.source.table} · {action.source.columns.join(", ")} · {action.source.limit} lignes maximum</small>}
      <pre>{action.code}</pre>
    </>}
    <small>Destination · {action.table}{action.type === "api_snapshot" && " · " +
      Object.entries(action.fields).map(([field, path]) => path + " → " + field).join(", ")}</small>
  </section>;
}

export function TestDialog({ choices, slug, revisionId, version, draft, close, refresh, result }: {
  choices: Choice[]; slug: string; revisionId: string; version: number; draft: boolean;
  close(): void; refresh(): void; result(value: TestedJob): void;
}) {
  const [confirmed, confirm] = useState(false);
  const [index, setIndex] = useState(0);
  const { busy, run, error } = useMutation();
  const post = choices.some(({ test }) => test.target?.method === "POST");
  const remote = choices.some(({ test, job }) => test.target || job.definition.action.type === "app_snapshot");
  const multiple = choices.length > 1;
  async function send() {
    try {
      for (const [i, { test }] of choices.entries()) {
        setIndex(i);
        const response = await call("testJob", { slug, revisionId, job: test.name },
          { version, stamp: test.stamp!, confirm: true, ...(post && { confirmPost: true as const }) });
        result(response);
      }
      close();
    } finally { refresh(); }
  }
  return <Dialog title={multiple ? "Tester les lectures ?" : "Tester cette tâche ?"} busy={busy} close={close}>
    <div className="job-test-dialog">
      <small>{draft ? "Brouillon · " + revisionId.slice(0, 8) : "Version en ligne · v" + version}
        {remote ? " · Connexion réelle" : draft && " · Données d’aperçu"}</small>
      <p>Les tables et les horaires de l’app restent intacts.
        {remote && " Les appels réels comptent dans vos quotas."}
        {multiple && " Chaque POST doit être testé séparément."}</p>
      {choices.map(choice => <RequestDetails key={choice.job.name} {...choice} />)}
      {post && <label className="job-post-confirm">
        <input type="checkbox" checked={confirmed} disabled={busy} onChange={event => confirm(event.target.checked)} />
        <span>J’autorise cette requête POST réelle. Elle peut modifier des données chez le fournisseur.</span>
      </label>}
      {choices.some(({ test }) => test.status === "unknown") && <p className="danger">Le dernier résultat est inconnu. Vérifiez le service avant de renvoyer la requête.</p>}
      <Failure error={error} />
      {error && post && <small>Consultez le dernier résultat et le fournisseur avant tout nouvel envoi.</small>}
      <div className="actions">
        <button className="button" data-autofocus disabled={busy} onClick={close}>{error ? "Fermer" : "Annuler"}</button>
        {!error && <button className="button primary" disabled={busy || (post && !confirmed)} onClick={() => run(send)}>
          {busy ? "Test " + (index + 1) + " / " + choices.length + "…" : multiple ? "Lancer les " + choices.length + " tests" : "Lancer le test"}
        </button>}
      </div>
    </div>
  </Dialog>;
}
