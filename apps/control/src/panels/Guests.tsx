import { useState } from "react";
import { Mail, UserPlus } from "lucide-react";
import type { AppMember, Output, WorkspaceMember } from "../../../../packages/core/src/index.js";
import { CopyLine, Dialog, Failure, Loading, useFocusAfterRefresh } from "../ui.js";
import { call } from "./api.js";
import { Confirm, date, useMutation } from "./shared.js";
import { memberAccess, type AccessSources } from "./sharing.js";

type Props = {
  slug: string;
  data?: Output<"guests"> | null;
  error: string;
  retry(): void;
  members?: WorkspaceMember[];
  roles: AppMember[];
  sources: AccessSources;
};

export function Guests({ slug, data, error, retry, members, roles, sources }: Props) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const save = useMutation();
  const status = useFocusAfterRefresh<HTMLParagraphElement>(data);
  return <details className="sheet guest-directory">
    <summary><Mail aria-hidden="true" /> <span>Invités par e-mail</span>
      {data && <small>{data.guests.length > 1 ? data.guests.length + " adresses autorisées" :
        data.guests.length === 1 ? "1 adresse autorisée" : "Aucune adresse autorisée"}
        {data.ready ? " · Connexion séparée" : " · Expéditeur à configurer"}</small>}
    </summary>
    {!data ? <Loading error={error} retry={retry} /> : <>
      <p>Un invité peut utiliser cette app, modifier les données partagées et accéder aux fichiers d’équipe.
        Les relevés internes, le Studio et les connexions de l’équipe restent inaccessibles.</p>
      {data.ready ? <>
        <div className="row flow">
          <strong>Page de connexion des invités</strong>
          <button className="button" onClick={() => setOpen(true)}><UserPlus /> Autoriser une adresse</button>
        </div>
        {notice && <p role="status" tabIndex={-1} ref={status}>{notice}</p>}
        <CopyLine label="la page de connexion des invités" value={location.origin + "/acces/" + encodeURIComponent(slug)} />
        <small>Envoyez cette page à votre invité. Il y saisit son adresse pour recevoir un lien à usage unique, valable 15 minutes.</small>
      </> : <>
        <p>Activez une clé Resend propre à cette app ou un expéditeur d’équipe autorisé à écrire aux invités.
          Revenez ensuite dans Accès pour autoriser une adresse.</p>
        <a className="button" href="#services">Ouvrir les services</a>
        {notice && <p role="status" tabIndex={-1} ref={status}>{notice}</p>}
      </>}
      <ul className="records">{data.guests.map(person => {
        const member = members?.find(m => m.email.toLowerCase() === person.email.toLowerCase());
        const account = member && memberAccess(member, roles.find(r => r.id === member.id)?.role, sources);
        return <li key={person.id}>
          <div>
            <strong>{person.name}</strong>
            <small>{person.email}</small>
            <small>{person.lastLogin ? "Dernière connexion le " + date(person.lastLogin) : "Aucune connexion"}</small>
            {account?.role && <small>Un compte Milk autorisé utilise aussi cette adresse.</small>}
          </div>
          <Confirm label="Révoquer" title="Révoquer l’accès invité ?" danger action={async () => {
            await call("revokeGuest", { slug, guest: person.id }, {});
            setNotice("Accès invité révoqué. Les autres accès restent inchangés.");
            retry();
          }}>
            <p>Les sessions et liens invités de {person.email} seront immédiatement invalidés.
              Les contributions partagées et les contenus déjà téléchargés resteront disponibles.</p>
            <p>{account?.role ? "Le compte Milk associé à cette adresse conserve son accès." :
              "Les droits des comptes Milk restent inchangés."} Le lien visiteur n’est pas modifié.</p>
          </Confirm>
        </li>;
      })}</ul>
    </>}
    {open && <Dialog title="Autoriser une adresse" close={() => setOpen(false)} busy={save.busy}>
      <form onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const email = String(form.get("email")).trim();
        void save.run(async () => {
          await call("addGuest", { slug }, { name: String(form.get("name")), email });
          setOpen(false);
          setNotice("Adresse autorisée. Aucun e-mail envoyé. Copiez la page de connexion ci-dessous.");
          retry();
        });
      }}>
        <label>Pseudo de l’invité
          <input name="name" required maxLength={80} data-autofocus autoComplete="off" disabled={save.busy} />
        </label>
        <label>Adresse e-mail de l’invité
          <input name="email" type="email" maxLength={254} required autoComplete="off" disabled={save.busy} />
        </label>
        <p>L’invité pourra modifier les données partagées et accéder aux fichiers d’équipe.
          Son identité sera distincte de tout compte Milk avec cette adresse.</p>
        <p>Cette étape n’envoie aucun e-mail. La personne devra demander son lien depuis la page de connexion.</p>
        <Failure error={save.error} />
        <button disabled={save.busy} className="button primary">{save.busy ? "Ajout…" : "Autoriser"}</button>
      </form>
    </Dialog>}
  </details>;
}
