import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import "./services.css";
import { CalendarClock, CircleCheck, CircleX, CodeXml, Pause, Play, Plus, RefreshCw, Timer } from "lucide-react";
import { apiSource } from "../../../../packages/core/src/api-snapshot.js";
import { latestReportRead } from "../../../../packages/core/src/report-query.js";
import type { JobRun, JobStatus, SourceHealth, TestedJob } from "../../../../packages/core/src/index.js";
import { JobExcerpt, TestBar, TestDialog, TestLine, useJobTests, type Choice } from "./JobTests.js";
import { CompactSource, focusJob, SourceLine, SourceOverview } from "./JobHealth.js";
import { describeFailure } from "./job-results.js";
import { CopyLine, Failure, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { type DraftProps, workingId } from "./Draft.js";
import { Confirm, date, useMutation } from "./shared.js";

const JobEditor = lazy(() => import("./JobEditor.js").then(m => ({ default: m.JobEditor })));

function JobControls({ compact, testStatus, children }: { compact?: SourceHealth; testStatus?: string; children: ReactNode }) {
  if (!compact) return children;
  return <details className="source-controls">
    <CompactSource source={compact} testStatus={testStatus} />
    {children}
  </details>;
}

function result(run: JobRun) {
  if (run.running) return "Exécution en cours…";
  if (run.error) return describeFailure(run.error, run);
  return run.rows + (run.rows === 1 ? " ligne" : " lignes");
}

const sample = [
  "services:", "  database:", "    schema: milk/schema.yaml", "  jobs:", "    rapport:",
  '      cron: "0 8 * * *"', "      timezone: Europe/Paris", "      action:", "        type: insert",
  "        table: stats", "        values:", "          jour: { clock: today }", "          total: { aggregate: count, from: commandes }",
].join("\n");

export function Jobs(props: DraftProps) {
  const { app } = props;
  const { slug, version } = app;
  const { data, error, retry } = useLoad(signal => call("jobs", { slug }, {}, signal), { keep: true });
  useEffect(() => {
    if (!data) return;
    const pending = data.runs.some(run => run.running);
    const next = Math.min(...data.jobs.flatMap(job => job.enabled && job.nextRun ? [Date.parse(job.nextRun)] : []));
    if (!pending && !Number.isFinite(next)) return;
    // Wake once near the next slot. Poll only while a worker may be collecting a report.
    const ms = pending ? 2400 : next + 4000 - Date.now();
    const timer = window.setTimeout(() => { if (!document.hidden) retry(); },
      ms < -60000 ? 60000 : Math.min(Math.max(3000, ms), 2147483647));
    const resume = () => { if (!document.hidden && (pending || next <= Date.now())) retry(); };
    document.addEventListener("visibilitychange", resume);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", resume); };
  }, [data]);
  const revisionId = workingId(app);
  const loaded = !!data;
  useEffect(() => {
    const name = new URLSearchParams(location.search).get("job");
    if (loaded && name && app.review?.state !== "draft") focusJob(name);
  }, [loaded, revisionId]);
  const tests = useJobTests(slug, revisionId, version);
  const [choices, openTests] = useState<Choice[]>();
  const [latest, setLatest] = useState<Record<string, TestedJob>>({});
  const [edit, setEdit] = useState<JobStatus | { convert: JobStatus } | "create" | "api" | "script">();
  const [notice, setNotice] = useState<{
    name: string; enabled: boolean; message: string; failed?: boolean; activated?: boolean;
  }>();
  const change = useMutation();
  const converting = typeof edit === "object" && "convert" in edit;
  const current = typeof edit === "object" ? ("convert" in edit ? edit.convert : edit) : undefined;
  if (!data) return <Loading error={error} retry={retry} />;
  const preview = app.review?.state === "draft";
  const health = preview ? undefined : data.health;
  if (health && (health.version !== version || health.revisionId !== app.revisionId)) {
    return <Loading error="La version en ligne a changé. Actualisez le Studio avant de modifier une tâche."
      retry={() => location.reload()} />;
  }
  const jobs: JobStatus[] = preview ? app.review!.jobs.flatMap(({ name, after }) =>
    after ? [{ name, enabled: false, nextRun: null, definition: after }] : []) : data.jobs;
  // The refreshed receipt takes precedence over an earlier activation notice.
  const showNotice = !preview && notice && jobs.some(job => job.name === notice.name && job.enabled === notice.enabled) &&
    !(notice.activated && health?.sources.some(source => source.name === notice.name && source.lastScheduled));
  return (
    <div className="jobs">
      <div className="row flow">
        <h2>Tâches planifiées</h2>
        <div className="actions">
          {app.database === "ready" && <button className="button" onClick={() => setEdit("create")}><Plus /> Nouvelle tâche</button>}
          <button className="button" onClick={() => setEdit("script")}><CodeXml /> Script JavaScript</button>
          <button className="button primary" onClick={() => setEdit("api")}><RefreshCw /> Synchroniser une API</button>
        </div>
      </div>
      <p>{preview ? "Testez ce brouillon avant publication. Les tâches automatiques restent désactivées dans l’aperçu." :
        "Les tâches s’exécutent sur le serveur, même quand l’app est fermée."}
        {app.role !== "owner" && " Seul le propriétaire peut les activer ou les exécuter."}</p>
      {showNotice && <p role="status" data-failed={notice.failed}>{notice.message}</p>}
      <Failure error={change.error} />
      {health && jobs.some(job => job.definition.action.type !== "update") && <SourceOverview health={health} />}
      {jobs.length > 0 && (tests.data
        ? <TestBar data={tests.data} jobs={jobs} open={openTests} refresh={tests.retry} live={!!health} />
        : tests.error ? <button className="text-link" onClick={tests.retry}>Tests indisponibles · Actualiser les résultats</button>
          : <small>Lecture des tests…</small>)}
      <div className="studio-grid">
        <div className="stack">
          {!jobs.length && <div className="sheet jobs-intro">
            <CalendarClock />
            <h3>Des données à jour, même app fermée</h3>
            <p>Relevez vos indicateurs toutes les heures ou calculez le total de vos commandes chaque matin.</p>
            {app.database !== "ready" && <p>Les scripts et les synchronisations peuvent créer leur table de relevés.
              Vous pouvez aussi <a className="text-link" href="#donnees">créer une table</a> dans le Studio.</p>}
            <details><summary>Exemple à ajouter dans milk.yaml</summary><CopyLine label="la tâche" value={sample} /></details>
          </div>}
          {jobs.map(job => {
            const { name, enabled, definition: { cron, timezone, action } } = job;
            const params = { slug, job: name };
            const request = apiSource(action);
            const test = tests.data?.tests.find(item => item.name === name);
            const source = health?.sources.find(item => item.name === name);
            const compact = jobs.length > 3 && action.type !== "update" ? source : undefined;
            async function toggle() {
              await call("toggleJob", params, { version, enabled: !enabled });
              setNotice({ name, enabled: !enabled, activated: !enabled,
                message: name + (enabled ? " est en pause." : " est active. En attente de la première exécution planifiée.") });
              retry();
            }
            return <article className={"sheet job-card" + (compact ? " job-short" : "")} key={name} id={"job-" + name} tabIndex={-1} aria-label={name}>
              <JobControls compact={compact} testStatus={test?.status}>
              {!compact && <div className="row flow">
                <strong><Timer /> {name}</strong>
                <span className={enabled ? "tag live" : "tag"}>{enabled ? "Active" : !version || preview ? "Brouillon" : "En pause"}</span>
              </div>}
              {health && source && action.type !== "update" && <SourceLine job={job} health={health} source={source}
                slug={slug} owner={app.role === "owner"} refresh={retry} />}
              <p>{action.type === "app_snapshot" ? <>Indicateur partagé · <code>{action.app}</code> vers </> :
                action.type === "script" ? <>JavaScript · {request ? request.method + " " + request.api :
                  action.source?.type === "rows" ? action.source.table : "Calcul"} vers </> :
                action.type === "api_snapshot" ? <>{action.method} · <code>{action.api}</code> vers </> :
                action.type === "stripe_balance" ? <>Solde Stripe · {action.currency.toUpperCase()} via <code>{action.api}</code> vers </> :
                action.type === "insert" ? "Ajout dans " : "Mise à jour de "}<code>{action.table}</code>
                {action.type === "app_snapshot" && <code>.{action.column}</code>}
                <small><code>{cron}</code> · {timezone ?? "UTC"}</small></p>
              {action.type === "api_snapshot" && <div className="snapshot-target">
                <small>{Object.entries(action.fields).map(([field, path]) => path + " → " + field).join(" · ")}</small>
                {action.method === "POST" && <small className="api-warning">POST peut modifier des données. Vérifiez la requête avant de l’activer.</small>}
                <button className="text-link convert-script" onClick={() => setEdit({ convert: job })}>
                  <CodeXml size={16} /> Transformer avec JavaScript
                </button>
              </div>}
              {action.type === "script" && <div className="snapshot-target">
                {action.source?.type === "rows" && <small>{action.source.columns.join(", ")} · {action.source.limit} lignes maximum</small>}
                {request?.method === "POST" && <small className="api-warning">POST peut modifier des données chez le fournisseur.</small>}
                <details><summary>Voir le script</summary><pre>{action.code}</pre></details>
              </div>}
              {action.type !== "update" && <details className="snapshot-target"><summary>Lire le dernier relevé</summary>
                <small>Le serveur renvoie uniquement la dernière ligne de cette tâche, même si plusieurs sources partagent la table.</small>
                <CopyLine label="la lecture du relevé" value={latestReportRead(action.table, name)} />
              </details>}
              {job.nextRun && <p>Prochaine exécution · {date(job.nextRun)} <small>Heure de votre appareil</small></p>}
              <details><summary>Voir l’action</summary>
                <CopyLine label="la définition" value={JSON.stringify(action, null, 2)} />
              </details>
              {test && <TestLine job={job} test={test} open={openTests} latest={latest[name]} />}
              <div className="actions">
                {app.role === "owner" && version > 0 && !preview && <>
                  {!enabled && request?.method === "POST"
                    ? <Confirm primary label="Activer" title="Autoriser les envois planifiés ?" action={toggle}>
                        <p>La tâche <strong>{name}</strong> enverra une requête POST via <code>{request.api}</code> à chaque échéance.
                          Ces requêtes peuvent modifier des données chez le fournisseur.</p>
                        <p>Horaire · <code>{cron}</code> · {timezone ?? "UTC"}</p>
                      </Confirm>
                    : <button className="button primary" disabled={change.busy} onClick={() => change.run(toggle)}>
                        {enabled ? <><Pause /> Suspendre</> : <><Play /> Activer</>}
                      </button>}
                  <Confirm label="Exécuter maintenant" title="Exécuter cette tâche ?" action={async () => {
                    const run = await call("runJob", params, { version });
                    setNotice({ name, enabled, failed: !!run.error, message: "Exécution manuelle · " + name + " · " + result(run) +
                      (!enabled ? " · La tâche reste en pause." : "") });
                    retry();
                  }}>
                    {request && <p>Milk va envoyer une requête {request.method} via <code>{request.api}</code>.
                      {request.method === "POST" && " Elle peut modifier des données chez le fournisseur."}</p>}
                    {action.type === "script" && <pre>{action.code}</pre>}
                    {action.type === "app_snapshot" && <p>Milk va lire l’indicateur partagé <code>{action.app}</code> et enregistrer sa valeur dans <code>{action.column}</code>.</p>}
                    {action.type === "stripe_balance" && <p>Milk va lire le solde disponible en {action.currency.toUpperCase()} via <code>{action.api}</code>.</p>}
                    <p>Cette action modifiera la table <code>{action.table}</code> de la version en ligne. L’horaire de la prochaine exécution sera conservé.</p>
                  </Confirm>
                </>}
                <button className="button" onClick={() => setEdit(job)}>Modifier la tâche</button>
                <Confirm label="Retirer" title="Retirer la tâche ?" action={async () => {
                  const { revisionId } = await call("createDraft", { slug }, { revisionId: workingId(app), version, job: { name, definition: null } });
                  props.drafted("Brouillon créé. La tâche sera retirée à la publication.", revisionId);
                }}><p>Milk préparera un brouillon sans la tâche <strong>{name}</strong>. Vous pouvez la suspendre dès maintenant si nécessaire.</p></Confirm>
              </div>
              </JobControls>
            </article>;
          })}
        </div>
        <aside className="sheet job-history">
          <div className="row flow"><strong>Dernières exécutions{preview && " en ligne"}</strong><button className="text-link" onClick={retry}>Rafraîchir</button></div>
          {!data.runs.length && <p>Aucune exécution pour le moment.</p>}
          <ol>{data.runs.map(run => <li key={run.id}>
            {run.running ? <Timer /> : run.error ? <CircleX className="danger" /> : <CircleCheck />}
            <div>
              <strong>{run.name}</strong> · {result(run)}
              <JobExcerpt excerpt={run.excerpt} />
              <small>{date(run.startedAt)}</small>
              <small>{run.trigger === "manual" ? "Manuelle" : "Planifiée"} · v{run.version}{!run.running && " · " + run.durationMs + " ms"}</small>
            </div>
          </li>)}</ol>
        </aside>
      </div>
      {choices && <TestDialog choices={choices} slug={slug} revisionId={revisionId} version={version}
        draft={preview} close={() => openTests(undefined)} refresh={tests.retry}
        result={result => setLatest(all => ({ ...all, [result.test.name]: result }))} />}
      {edit && <Suspense fallback={<div role="status">Ouverture de la tâche…</div>}>
        <JobEditor {...props} current={current} close={() => setEdit(undefined)}
          script={edit === "script" || converting || current?.definition.action.type === "script"}
          synchronization={edit === "api" || (!converting && current?.definition.action.type === "api_snapshot")} />
      </Suspense>}
    </div>
  );
}
