import { useState } from "react";
import { ArrowUpRight, Globe, KeyRound, LockKeyhole } from "lucide-react";
import type { Output } from "../../../../packages/core/src/index.js";
import { CopyLine, Dialog, Failure, Loading, PasswordInput } from "../ui.js";
import { call, useLoad } from "./api.js";
import { Confirm, useMutation } from "./shared.js";

type Share = "open" | "protected";
type Visibility = Output<"publicAccess">;
type Props = { slug: string; refresh(message: string): void };

async function update(slug: string, current: Visibility, fields: Visibility["fields"] | null, password?: string | null) {
  const { shareId, version, revisionId } = current;
  return call("setPublicAccess", { slug }, { shareId, version, revisionId, fields, password });
}

function Publication({ slug, current, refresh, close, mode }: Props & { current: Visibility; close(): void; mode: Share }) {
  const [protectedLink, protect] = useState(mode === "protected");
  const [replace, changePassword] = useState(false);
  const needPassword = protectedLink && (!current.passwordProtected || replace);
  const removePassword = !protectedLink && current.passwordProtected;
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
  return <Dialog title="Partager l’application" close={close} busy={save.busy} stage={needPassword}>
    <form className="public-editor" method="post" onSubmit={event => {
      event.preventDefault();
      const password = needPassword ? String(new FormData(event.currentTarget).get("access")) :
        removePassword ? null : undefined;
      void save.run(async () => {
        await update(slug, current, fields, password);
        close();
        refresh(protectedLink ? "Lien protégé. Transmettez le mot de passe séparément." :
          "Application publique. Le lien fonctionne sans compte Milk.");
      });
    }}>
      <p>Les visiteurs verront la version en ligne (v{current.version}) et les suivantes sans compte Milk.
        Vérifiez les fichiers inclus dans le site. Les brouillons restent privés.</p>
      <fieldset className="share-mode" disabled={save.busy}>
        <legend>Accès par lien</legend>
        <label><input type="radio" name="mode" checked={!protectedLink} onChange={() => protect(false)} />
          <Globe /> Sans mot de passe</label>
        <label><input type="radio" name="mode" checked={protectedLink} onChange={() => protect(true)} />
          <KeyRound /> Avec mot de passe</label>
      </fieldset>
      {needPassword ? <div className="share-secret">
        <label htmlFor="access">{current.passwordProtected ? "Nouveau mot de passe" : "Mot de passe du lien"}</label>
        <PasswordInput id="access" name="access" required minLength={8} maxLength={128}
          autoComplete="new-password" pattern={".*\\S.*"} title="Saisissez autre chose que des espaces"
          data-autofocus aria-describedby="share-help" disabled={save.busy} />
        <small id="share-help">De 8 à 128 caractères. Envoyez-le séparément aux visiteurs. Milk ne pourra pas vous le réafficher.</small>
      </div> : protectedLink && <button className="text-link" type="button" disabled={save.busy}
        onClick={() => changePassword(true)}>Changer le mot de passe</button>}
      {protectedLink && current.passwordProtected &&
        <small>Enregistrer ferme toutes les sessions des visiteurs. Ils devront saisir le mot de passe à nouveau.</small>}
      {removePassword && <p className="callout">Toute personne disposant du lien pourra ouvrir le site et consulter les données sélectionnées.</p>}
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
        <strong>{count === 0 ? "Site seul · Aucune donnée de la base" :
          protectedLink ? (count === 1 ? "1 colonne partagée" : count + " colonnes partagées") :
            count === 1 ? "1 colonne publique" : count + " colonnes publiques"}</strong>
        <small>Les visiteurs peuvent télécharger les fichiers inclus dans le site, y compris les données JSON. Vérifiez leur contenu avant de partager.</small>
        <small>Les visiteurs ne pourront ni modifier la base, ni lire les fichiers du stockage, ni utiliser vos variables, connexions ou e-mails.</small>
      </div>
      <Failure error={save.error} />
      <div className="actions">
        <button className="button" type="button" onClick={close} disabled={save.busy}>Annuler</button>
        <button className="button primary" disabled={save.busy}>{protectedLink ? <KeyRound /> : <Globe />}
          {save.busy ? "Enregistrement…" : removePassword ? "Retirer le mot de passe" :
            needPassword ? (current.passwordProtected ? "Changer le mot de passe" : "Protéger le lien") :
              current.shareId ? "Enregistrer" : "Confirmer l’accès public"}
        </button>
      </div>
    </form>
  </Dialog>;
}

function LinkCard({ slug }: { slug: string }) {
  const { data, error, retry } = useLoad(signal => call("publicCard", { slug }, {}, signal));
  const [unavailable, setUnavailable] = useState(false);
  if (!data) return <Loading error={error} retry={retry} />;
  return <div className="shared-preview">
    <figure>
      {unavailable ? <button className="button" onClick={() => { setUnavailable(false); retry(); }}>Recharger l’image</button> :
        <img alt="" src={`/share/${slug}/${data.file}`} onError={() => setUnavailable(true)} />}
      <figcaption>
        <small>{location.host}</small>
        <strong>{data.title}</strong>
        <span>{data.description}</span>
      </figcaption>
    </figure>
    <div>
      <strong>Version en ligne · v{data.version}</strong>
      <p>{data.artwork === "generated" ? "Image créée à partir du titre public." :
        data.artwork === "cover" ? "Image de couverture de l’application." : "Image de partage fournie par l’application."}</p>
      <small>Votre agent peut modifier le titre et la description dans <code>index.html</code> et ajouter
        une image <code>milk-share.png</code> de 1 200 × 630 pixels.</small>
      <p>Slack affiche encore l’ancien aperçu ? Copiez ce lien. Il ouvre toujours la dernière version.</p>
      <CopyLine value={location.origin + "/apps/" + slug + "?v=" + data.version} label="le lien pour actualiser l’aperçu" />
    </div>
  </div>;
}

export function PublicAccess({ slug, published, refresh }: Props & { published: boolean }) {
  const [editing, setEditing] = useState<Share>();
  const [showCard, setShowCard] = useState(false);
  const { data, error, retry } = useLoad(async signal => published ? call("publicAccess", { slug }, {}, signal) : null);
  const url = location.origin + "/apps/" + slug;
  if (data === undefined) return <Loading error={error} retry={retry} />;
  return <section className="sheet milk-auth" aria-label="Visibilité de l’application">
    {data?.shareId ? <>
      <div className="row flow">
        <strong>{data.passwordProtected ? <><KeyRound /> Lien protégé · Mot de passe</> :
          <><Globe /> Public · Sans connexion</>}</strong>
        <a className="text-link" href={url + "?visiteur"} target="_blank" rel="noreferrer">Voir comme un visiteur <ArrowUpRight /></a>
      </div>
      <p>{data.passwordProtected ? "Le mot de passe ouvre un accès en lecture seule pendant 12 heures." :
        "Les visiteurs accèdent à la version en ligne en lecture seule."} Les membres autorisés conservent leurs droits une fois connectés à Milk.</p>
      {Object.keys(data.fields).length ? <ul className="public-fields">
        {Object.entries(data.fields).map(([name, cols]) => <li key={name}><code>{name}</code> · {cols.join(", ")}</li>)}
      </ul> : <small>Aucune table n’est partagée. Les fichiers inclus dans le site restent accessibles aux visiteurs.</small>}
      <CopyLine value={url} label={data.passwordProtected ? "le lien protégé" : "le lien public"} />
      {data.passwordProtected ? <small>L’aperçu partagé masque le titre, la description et l’image du site.</small> :
        <details className="shared-link" onToggle={event => setShowCard(event.currentTarget.open)}>
          <summary>Aperçu du lien partagé</summary>
          {showCard && <LinkCard key={data.shareId + data.revisionId} slug={slug} />}
        </details>}
      <div className="actions">
        <button className="button" onClick={() => setEditing(data.passwordProtected ? "protected" : "open")}>Gérer le lien</button>
        {!data.passwordProtected && <button className="button" onClick={() => setEditing("protected")}><KeyRound /> Ajouter un mot de passe</button>}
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
      </div>
      <p>Un lien seul ne donne aucun accès. Milk vérifie le compte et les droits des membres, même sur un domaine personnalisé.</p>
      {published ? <>
        <small>Les invités par e-mail utilisent un lien de connexion séparé.</small>
        <CopyLine value={url} label="le lien privé" />
        <div className="actions">
          <button className="button" onClick={() => setEditing("protected")}><KeyRound /> Partager avec un mot de passe</button>
          <button className="button" onClick={() => setEditing("open")}><Globe /> Rendre publique</button>
        </div>
      </> : <small>La publication d’une première version permet d’activer l’accès public.</small>}
    </>}
    {editing && data && <Publication slug={slug} current={data} refresh={refresh} mode={editing} close={() => setEditing(undefined)} />}
  </section>;
}
