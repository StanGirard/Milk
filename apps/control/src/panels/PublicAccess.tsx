import { useState } from "react";
import { ArrowUpRight, Globe, LockKeyhole } from "lucide-react";
import type { Output } from "../../../../packages/core/src/index.js";
import { CopyLine, Dialog, Failure, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { Confirm, useMutation } from "./shared.js";

type Visibility = Output<"publicAccess">;
type Props = { slug: string; refresh(message: string): void };

async function update(slug: string, current: Visibility, fields: Visibility["fields"] | null) {
  const { shareId, version, revisionId } = current;
  return call("setPublicAccess", { slug }, { shareId, version, revisionId, fields });
}

function Publication({ slug, current, refresh, close }: Props & { current: Visibility; close(): void }) {
  const [fields, select] = useState(current.fields);
  const save = useMutation();
  const count = Object.values(fields).flat().length;
  function toggle(table: string, column: string, checked: boolean) {
    const next = { ...fields };
    const previous = fields[table] ?? [];
    const columns = checked ? [...previous, column] : previous.filter(name => name !== column);
    if (columns.length) next[table] = columns;
    else delete next[table];
    select(next);
  }
  return <Dialog title={current.shareId ? "Données publiques" : "Rendre l’application publique ?"} close={close} busy={save.busy}>
    <form className="public-editor" onSubmit={event => {
      event.preventDefault();
      void save.run(async () => {
        await update(slug, current, fields);
        close();
        refresh(current.shareId ? "Accès public mis à jour." : "Application publique. Le lien fonctionne sans compte Milk.");
      });
    }}>
      <p>Toute personne pourra ouvrir la version en ligne (v{current.version}) et les suivantes sans connexion.
        Vérifiez les textes, images et fichiers inclus dans le site. Les brouillons restent privés.</p>
      {!!Object.keys(current.available).length && <>
        <strong>Données visibles en lecture seule</strong>
        <small>Cochez uniquement les colonnes à publier. Chaque sélection inclut toutes les lignes actuelles et futures,
          leur identifiant et leur date de création. Les nouvelles colonnes resteront privées.</small>
        <div className="public-tables">
          {Object.entries(current.available).map(([table, columns]) =>
            <fieldset key={table} disabled={save.busy}>
              <legend>{table}</legend>
              {columns.map(column => <label key={column}>
                <input type="checkbox" checked={fields[table]?.includes(column) ?? false}
                  onChange={event => toggle(table, column, event.currentTarget.checked)} />
                <code>{column}</code>
              </label>)}
            </fieldset>)}
        </div>
      </>}
      <div className="public-recap">
        <strong>{count === 0 ? "Site seul · Aucune donnée de la base" : count === 1 ? "1 colonne publique" : count + " colonnes publiques"}</strong>
        <small>Les visiteurs ne pourront ni modifier la base, ni lire les fichiers du stockage, ni utiliser vos variables, connexions ou e-mails.</small>
      </div>
      <Failure error={save.error} />
      <div className="actions">
        <button className="button" type="button" onClick={close} disabled={save.busy}>Annuler</button>
        <button className="button primary" disabled={save.busy}><Globe />
          {save.busy ? "Enregistrement…" : current.shareId ? "Enregistrer" : "Confirmer l’accès public"}
        </button>
      </div>
    </form>
  </Dialog>;
}

export function PublicAccess({ slug, published, refresh }: Props & { published: boolean }) {
  const [editing, setEditing] = useState(false);
  const { data, error, retry } = useLoad(async signal => published ? call("publicAccess", { slug }, {}, signal) : null);
  const url = location.origin + "/apps/" + slug;
  if (data === undefined) return <Loading error={error} retry={retry} />;
  return <section className="sheet milk-auth" aria-label="Visibilité de l’application">
    {data?.shareId ? <>
      <div className="row flow">
        <strong><Globe /> Public · Sans connexion</strong>
        <a className="text-link" href={url + "?visiteur"} target="_blank" rel="noreferrer">Voir comme un visiteur <ArrowUpRight /></a>
      </div>
      <p>Les visiteurs accèdent à la version en ligne en lecture seule. Les membres autorisés conservent leurs droits une fois connectés à Milk.</p>
      {Object.keys(data.fields).length ? <ul className="public-fields">
        {Object.entries(data.fields).map(([name, cols]) => <li key={name}><code>{name}</code> · {cols.join(", ")}</li>)}
      </ul> : <small>Aucune donnée de la base n’est publique.</small>}
      <CopyLine value={url} label="le lien public" />
      <div className="actions">
        <button className="button" onClick={() => setEditing(true)}>Données publiques</button>
        <Confirm title="Rétablir la connexion Milk ?" label="Rendre privée" action={async () => {
          await update(slug, data, null);
          refresh("Application privée. Les visiteurs n’ont plus accès au site ni aux données.");
        }}>
          <p>Le même lien demandera une connexion Milk. Les accès des membres et les invitations par e-mail resteront valables.
            Les contenus déjà téléchargés ne peuvent pas être retirés.</p>
        </Confirm>
      </div>
    </> : <>
      <div className="row flow">
        <strong><LockKeyhole /> Privé · Connexion Milk</strong>
        {published && <button className="button" onClick={() => setEditing(true)}><Globe /> Rendre publique</button>}
      </div>
      <p>Un lien seul ne donne aucun accès. Milk vérifie le compte et les droits des membres, même sur un domaine personnalisé.</p>
      {published ? <>
        <small>Les invités par e-mail utilisent un lien de connexion séparé.</small>
        <CopyLine value={url} label="le lien privé" />
      </> : <small>La publication d’une première version permet d’activer l’accès public.</small>}
    </>}
    {editing && data && <Publication slug={slug} current={data} refresh={refresh} close={() => setEditing(false)} />}
  </section>;
}
