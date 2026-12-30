import { useState } from "react";
import { Check, FolderKey, Globe2, Search } from "lucide-react";
import type { Input, ResourceAccess, ResourceProject } from "../../../../packages/core/src/index.js";
import { Dialog, Failure } from "../ui.js";
import { call } from "./api.js";
import { useMutation } from "./shared.js";

type Choice = Input<"grantSender">["allowed"];
type PickerProps = {
  projects: ResourceProject[];
  allowed: Choice;
  change: (allowed: Choice) => void;
  linked?: string[];
  variable?: boolean;
  api?: boolean;
};

export function ProjectPicker({ projects, allowed, change, linked, variable, api }: PickerProps) {
  const [query, search] = useState("");
  const [previous, remember] = useState<Choice>([]);
  const list = projects.filter(p => [p.slug, p.name, p.ownerName].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const selected = new Set(allowed?.map(p => p.id));
  const visible = new Set(list.map(p => p.id));
  const hiddenCount = allowed?.filter(p => !visible.has(p.id)).length ?? 0;
  const allVisible = list.length > 0 && list.every(p => selected.has(p.id));
  function toggleVisible() {
    const current = allowed ?? [];
    if (allVisible) change(current.filter(p => !visible.has(p.id)));
    else change([...current, ...list.filter(p => !selected.has(p.id)).map(({ id, ownerId }) => ({ id, ownerId }))]);
  }
  return <fieldset className="resource-scope">
    <legend>Projets autorisés</legend>
    {api ? <div className="row flow">
      <small role="status">{allowed?.length || "Aucun"} projet{(allowed?.length ?? 0) > 1 ? "s" : ""} sur {projects.length}
        {hiddenCount > 0 && <> · dont {hiddenCount} hors filtre</>}
      </small>
      {list.length > 0 && <button type="button" className="text-link" onClick={toggleVisible}>
        {query.trim()
          ? (allVisible ? "Désélectionner " : "Sélectionner ") + (list.length === 1 ? "ce résultat" : "les " + list.length + " résultats")
          : allVisible ? "Tout désélectionner" : "Sélectionner les projets actuels"}
      </button>}
    </div> : <div className="service-choice">
      <button type="button" aria-pressed={allowed !== null} onClick={() => change(allowed ?? previous)}>
        <FolderKey /> Sur sélection <small>{allowed?.length || "Aucun"} projet{(allowed?.length ?? 0) > 1 ? "s" : ""}</small>
      </button>
      <button type="button" aria-pressed={allowed === null} onClick={() => {
        if (allowed !== null) remember(allowed);
        change(null);
      }}>
        <Globe2 /> Tous les projets <small>Actuels et futurs</small>
      </button>
    </div>}
    {allowed !== null && <>
      {projects.length > 6 && <label className="resource-filter"><Search size={16} aria-hidden="true" />
        <input type="search" aria-label="Filtrer les projets" value={query} onChange={e => search(e.target.value)}
          placeholder="Nom, adresse ou propriétaire" />
      </label>}
      {list.length > 0 && <div className="resource-projects">{list.map(p => {
        const on = selected.has(p.id);
        return <label key={p.id}>
          <input type="checkbox" checked={on} onChange={() => change(on ? allowed.filter(a => a.id !== p.id)
            : [...allowed, { id: p.id, ownerId: p.ownerId }])} />
          <span><strong>{p.name || p.slug}</strong><small>/{p.slug} · {p.ownerName}</small></span>
          {linked?.includes(p.id) && <small className={on ? "" : "danger"}>{on ? "Relié" : "À déconnecter"}</small>}
        </label>;
      })}</div>}
      {query.trim() && !list.length && <small>Aucun résultat pour cette recherche.</small>}
    </>}
    <small>{allowed?.length === 0
      ? "Aucun projet n’aura accès à cette ressource. Vous pourrez en autoriser plus tard."
      : api ? "Ces projets auront accès aux actions sélectionnées, selon les usages autorisés. Les nouveaux projets demanderont votre accord."
      : variable ? "La valeur sera lisible dans chaque projet autorisé dès l’enregistrement. Une valeur définie sur le projet reste prioritaire."
      : "Chaque propriétaire autorisé pourra connecter la ressource dans Studio. La clé reste sur le serveur."}</small>
  </fieldset>;
}

type AccessProps = {
  projects: ResourceProject[];
  access: ResourceAccess;
  title: string;
  resource: { sender: string } | { bucket: string };
  saved: (text: string) => void;
};

export function EditAccess(props: AccessProps) {
  const [open, show] = useState(false);
  return <>
    <button className="button" onClick={() => show(true)}><FolderKey /> Accès des projets</button>
    {open && <AccessDialog {...props} close={() => show(false)} />}
  </>;
}

function AccessDialog({ projects, access, title, resource, close, saved }: AccessProps & { close(): void }) {
  const { busy, run, error } = useMutation();
  const [allowed, change] = useState<Choice>(() => access.allowed === null ? null :
    projects.filter(p => access.allowed!.includes(p.id)).map(({ id, ownerId }) => ({ id, ownerId })));
  const removed = allowed === null ? [] : access.linked.filter(id => !allowed.some(p => p.id === id));
  const unchanged = allowed === null ? access.allowed === null : allowed.length === access.allowed?.length &&
    allowed.every(p => access.allowed?.includes(p.id));
  const required = "sender" in resource ? "Les envois s’arrêteront et les sessions invitées prendront fin."
    : "Les fichiers resteront dans S3. Il faudra reconnecter le même bucket pour les retrouver.";
  return <Dialog title="Accès des projets" close={close} busy={busy}>
    <form className="service-form" onSubmit={event => {
      event.preventDefault();
      if (unchanged) return;
      void run(async () => {
        const input = { revision: access.revision, allowed };
        if ("sender" in resource) await call("grantSender", resource, input);
        else await call("grantBucket", resource, input);
        close();
        saved("Accès des projets mis à jour.");
      });
    }}>
      <strong className="resource-title">{title}</strong>
      <ProjectPicker projects={projects} allowed={allowed} change={change} linked={access.linked} />
      {removed.length > 0 && <div className="resource-removal" key={removed.join(",")}>
        <strong>Déconnexion immédiate</strong>
        <p>{removed.map(id => "/" + (projects.find(p => p.id === id)?.slug ?? "projet")).join(", ")} · {required}</p>
        <small>Si vous rétablissez l’accès, chaque propriétaire devra reconnecter la ressource dans son projet.</small>
        <label><input type="checkbox" required /> Je confirme la déconnexion</label>
      </div>}
      <Failure error={error} />
      <button className="button primary" disabled={busy || unchanged}><Check /> {busy ? "Enregistrement…" : "Enregistrer les accès"}</button>
    </form>
  </Dialog>;
}

export function scopeText({ allowed }: ResourceAccess) {
  if (allowed === null) return "Tous les projets";
  if (!allowed.length) return "Aucun projet autorisé";
  return allowed.length === 1 ? "1 projet autorisé" : allowed.length + " projets autorisés";
}
