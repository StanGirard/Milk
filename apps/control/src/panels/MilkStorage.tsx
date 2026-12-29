import { useState } from "react";
import { ArrowUpRight, Check, HardDrive, Plus } from "lucide-react";
import type { ApiCatalog } from "../../../../packages/core/src/index.js";
import { Dialog, Failure, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { Source } from "./Draft.js";
import { useMutation } from "./shared.js";

type Projects = NonNullable<ApiCatalog["projects"]>;

export function MilkStorage({ projects }: { projects: Projects }) {
  const [dialog, open] = useState(false);
  return <section className="sheet team-senders milk-storage">
    <div className="row flow">
      <div className="app-identity">
        <span className="connector-symbol"><HardDrive /></span>
        <div><h2>Stockage Milk</h2><small>64 Mio par application · 5 Mio par fichier</small></div>
      </div>
      {!!projects.length && <button className="button primary" onClick={() => open(true)}><Plus /> Créer un espace</button>}
    </div>
    <p>Gardez les images et documents dans Milk, sans compte externe. Chaque application dispose de son propre espace privé.</p>
    {!projects.length && <small>Créez une application pour lui ajouter un espace de stockage.</small>}
    {dialog && projects.length > 0 && <Create projects={projects} close={() => open(false)} />}
  </section>;
}

function Create({ projects, close }: { projects: Projects; close(): void }) {
  const [slug, choose] = useState(projects[0].slug);
  const mutation = useMutation();
  return <Dialog title="Créer un espace Milk" close={close} busy={mutation.busy}>
    <label>Application
      <select value={slug} onChange={event => choose(event.target.value)} disabled={mutation.busy}>
        {projects.map(p => <option value={p.slug} key={p.slug}>{p.name} (/{p.slug})</option>)}
      </select>
    </label>
    <Destination key={slug} slug={slug} mutation={mutation} />
  </Dialog>;
}

function Destination({ slug, mutation: { busy, run, error } }: { slug: string; mutation: ReturnType<typeof useMutation> }) {
  const [revision, ready] = useState("");
  const { data, error: loadError, retry } = useLoad(async signal => {
    const [app, { storage }] = await Promise.all([
      call("detail", { slug }, {}, signal), call("services", { slug }, {}, signal),
    ]);
    return { app, storage };
  });
  if (!data) return <Loading error={loadError} retry={retry} />;
  const { app, storage } = data;
  if (revision) return <div className="storage-created" role="status">
    <p><Check /> Espace créé pour {app.name}. Publiez le brouillon pour le rendre accessible à l’application.</p>
    <a className="button primary" href={"/studio/" + slug + "?revision=" + revision}>Vérifier le brouillon <ArrowUpRight /></a>
  </div>;
  if (storage.settings || storage.visibility) return <div className="storage-created">
    <p>Le stockage est déjà déclaré ou configuré. Gérez cet espace depuis le Studio.</p>
    <a className="button" href={"/studio/" + slug + "#services"}>Gérer le stockage <ArrowUpRight /></a>
  </div>;
  return <form className="service-form" onSubmit={event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      const result = await call("createDraft", { slug }, {
        version: app.version, revisionId: String(form.get("base")),
        storage: { visibility: form.get("visibility") === "team" ? "team" : "personal", provision: true },
      });
      ready(result.revisionId);
    });
  }}>
    <Source app={app} />
    <label>Accès aux fichiers
      <select name="visibility">
        <option value="personal">Personnel · chacun voit ses fichiers</option>
        <option value="team">Partagé · membres de l’application</option>
      </select>
    </label>
    <small>Milk prépare un espace et un brouillon avec le stockage activé. La version en ligne reste inchangée.</small>
    <Failure error={error} />
    <button className="button primary" disabled={busy}>{busy ? "Création…" : "Créer l’espace et le brouillon"}</button>
  </form>;
}
