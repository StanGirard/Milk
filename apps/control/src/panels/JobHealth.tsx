import { ArrowDown, CalendarClock, ChevronDown, CircleCheck, CirclePause, TriangleAlert } from "lucide-react";
import type { JobHealth, JobStatus, SourceHealth } from "../../../../packages/core/src/index.js";
import { AgentCopy } from "./AgentCopy.js";
import { call } from "./api.js";
import { date, Confirm } from "./shared.js";
import "./job-health.css";

const states = {
  passed: "À jour", paused: "En pause", pending: "En attente", failed: "Échec", unknown: "À vérifier",
  denied: "Accès refusé", stale: "En retard", empty: "Aucune ligne", unscheduled: "Sans horaire",
};

function Marker({ source }: { source: SourceHealth }) {
  const Icon = source.status === "passed" ? CircleCheck : source.status === "paused" ? CirclePause :
    source.status === "pending" ? CalendarClock : TriangleAlert;
  return <Icon size={16} aria-hidden="true" />;
}

export function focusJob(name: string) {
  const element = document.getElementById("job-" + name);
  const controls = element?.querySelector<HTMLDetailsElement>(".source-controls");
  if (controls) controls.open = true;
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ block: "start" });
}

// Keep every last receipt visible while the long list is folded. A healthy
// schedule and a successful manual test are two different signals.
export function CompactSource({ source, testStatus }: { source: SourceHealth; testStatus?: string }) {
  const { status, lastSuccessAt, expected } = source;
  return <summary data-state={status}>
    <span className="source-key">{source.name}</span>
    <span className="source-state"><Marker source={source} /> {states[status]}</span>
    <ChevronDown size={17} aria-hidden="true" />
    <small>{lastSuccessAt ? <>Relevé du <time dateTime={lastSuccessAt}>{date(lastSuccessAt)}</time></> :
      "Aucun relevé automatique"}{!expected && " · Hors suivi"}
      {testStatus === "failed" && " · Échec du test manuel"}</small>
  </summary>;
}

export function SourceOverview({ health }: { health: JobHealth }) {
  const expected = health.sources.filter(item => item.expected);
  const waiting = expected.filter(item => item.status !== "passed");
  const count = expected.length - waiting.length;
  return <section className="source-overview" aria-label="Suivi des sources">
    <div className="source-heading">
      <h3 aria-live="polite">{!expected.length ? "Aucune source suivie" :
        count + " source" + (count > 1 ? "s" : "") + " à jour sur " + expected.length}</h3>
      <small>En ligne · v{health.version} · {date(health.checkedAt)}</small>
    </div>
    {!!expected.length && <div className="source-meter" aria-hidden="true">
      {expected.map(source => <span key={source.name} data-state={source.status} />)}
    </div>}
    <small>Seul un relevé enregistré à l’échéance confirme la mise à jour. Les tests et les lancements manuels sont exclus.</small>
    {!!waiting.length && <div className="source-links">
      {waiting.map(source => <button key={source.name} onClick={() => focusJob(source.name)} data-state={source.status}>
        <Marker source={source} /><span>{source.name} · {states[source.status]}</span><ArrowDown size={14} />
      </button>)}
    </div>}
  </section>;
}

function guidance(source: SourceHealth, job: JobStatus) {
  const { status, lastScheduled: last } = source;
  if (last?.running) return "Collecte en cours. Attendez la réponse avant toute autre action.";
  if (last?.error === "JOB_OUTCOME_UNKNOWN") return "Résultat inconnu. Vérifiez le service avant tout nouvel envoi.";
  if (status === "denied" || last?.error === "JOB_ACCESS" || last?.error === "JOB_AUTH") {
    return <a className="text-link" href={job.definition.action.type === "app_snapshot" ? "#echanges" : "#api"}>
      Vérifier les autorisations de la source
    </a>;
  }
  if (status === "paused") return source.expected ? "Cette source reste attendue. Réactivez-la pour obtenir le prochain relevé." :
    "La planification est suspendue.";
  if (status === "pending") return "En attente du prochain relevé automatique de cette version.";
  if (status === "stale") return "La dernière échéance est dépassée. Vérifiez l’horaire et le journal.";
  if (status === "unscheduled") return "Vérifiez l’horaire de la tâche.";
  if (status === "failed" || status === "empty") return "Vérifiez les données reçues et la table de destination.";
  if (status === "unknown") return "Impossible de confirmer la dernière mise à jour automatique.";
}

export function SourceLine({ source, health, job, slug, owner, refresh }: {
  source: SourceHealth; health: JobHealth; job: JobStatus; slug: string; owner: boolean; refresh(): void;
}) {
  const { expected, status, lastScheduled: last } = source;
  const { revisionId, version } = health;
  const title = expected ? "Retirer du suivi" : "Suivre cette source";
  const note = guidance(source, job);
  return <div className="source-detail" data-state={status}>
    <div className="source-stamp">
      <strong><Marker source={source} /> {status === "paused" ? expected ? "Relevé attendu" : "Suivi désactivé" : states[status]}</strong>
      <small>{source.lastSuccessAt ? "Dernier relevé automatique · " + date(source.lastSuccessAt) :
        "Aucun relevé automatique pour la v" + version}{!expected && status !== "paused" && " · Hors suivi"}</small>
    </div>
    {note && <small>{last?.error && <code>{last.error} · </code>}{note}</small>}
    <details>
      <summary>Diagnostic et suivi</summary>
      {last && <small>Dernier passage planifié · {date(last.scheduledAt)} · {last.running ? "en cours" :
        last.rows + (last.rows > 1 ? " lignes" : " ligne")}
        {!last.running && last.durationMs !== undefined && " · " + last.durationMs + " ms"}</small>}
      <div className="source-actions">
        <AgentCopy slug={slug} revision={revisionId} version={version} draft={false} source={source} />
        {owner && <Confirm label={title} title={title + " ?"} action={async () => {
          await call("monitorJob", { slug, job: job.name }, { version, expected: !expected });
          refresh();
        }}>
          <p>La tâche <strong>{source.name}</strong> {expected ? "ne comptera plus" : "comptera"} dans le total des sources attendues,
            même en pause. L’horaire et l’état de la tâche restent inchangés.</p>
        </Confirm>}
      </div>
    </details>
  </div>;
}
