import { localDemo } from "./local.js";
import { useState } from "react";
import { KeyRound, UserPlus } from "lucide-react";
import { CopyLine, Dialog, Failure, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { Confirm, date, useMutation } from "./shared.js";

function Directory({ slug, configure }: { slug: string; configure(): void }) {
  const { data, error, retry } = useLoad(signal => call("guests", { slug }, {}, signal), { keep: true });
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const save = useMutation();
  if (!data) return <Loading error={error} retry={retry} />;
  return <>
    <p>Un invité peut utiliser cette app et modifier ses données partagées. Il garde ses données personnelles.
      Il n’a accès ni aux autres applications ni aux connexions de l’équipe.</p>
    {data.ready ? <>
      <div className="row flow">
        <strong>Adresses autorisées · {data.guests.length}</strong>
        <button className="button" onClick={() => setOpen(true)}><UserPlus /> Autoriser une adresse</button>
      </div>
      <CopyLine label="la page de connexion des invités" value={location.origin + "/acces/" + slug} />
      <small>Partagez cette adresse. Resend envoie un lien de connexion individuel sur demande. Chaque lien fonctionne une fois pendant 15 minutes.</small>
    </> : <>
      <p>Pour envoyer les liens de connexion, activez une clé Resend propre à cette app ou un expéditeur d’équipe autorisé à écrire aux invités.</p>
      <button className="button" onClick={configure}>Ouvrir les services</button>
    </>}
    {notice && <p role="status">{notice}</p>}
    <ul className="records">{data.guests.map(person => <li key={person.id}>
      <div>
        <strong>{person.name}</strong>
        <small>{person.email}</small>
        <small>{person.lastLogin ? "Dernière connexion le " + date(person.lastLogin) : "Aucune connexion"}</small>
      </div>
      <Confirm label="Révoquer" title="Révoquer cet accès ?" danger action={async () => {
        await call("revokeGuest", { slug, guest: person.id }, {});
        setNotice("Accès révoqué.");
        retry();
      }}><p>Les sessions et liens de {person.email} seront immédiatement invalidés.
        Ses contributions partagées resteront dans l’app.</p></Confirm>
    </li>)}</ul>
    {open && <Dialog title="Autoriser une adresse" close={() => setOpen(false)} busy={save.busy}>
      <form onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void save.run(async () => {
          await call("addGuest", { slug }, { name: String(form.get("name")), email: String(form.get("email")) });
          setOpen(false);
          setNotice("Adresse autorisée. Copiez le lien à partager avec votre invité.");
          retry();
        });
      }}>
        <label>Pseudo de l’invité
          <input name="name" required maxLength={80} data-autofocus autoComplete="off" />
        </label>
        <label>Adresse e-mail de l’invité
          <input name="email" type="email" maxLength={254} required autoComplete="off" />
        </label>
        <p>Cette étape n’envoie aucun e-mail. La personne devra demander son lien depuis la page de connexion.</p>
        <Failure error={save.error} />
        <button disabled={save.busy} className="button primary">{save.busy ? "Ajout…" : "Autoriser"}</button>
      </form>
    </Dialog>}
  </>;
}

export function Guests(props: { slug: string; configure(): void }) {
  const [open, setOpen] = useState(false);
  if (localDemo) return null;
  return <details className="sheet guest-directory" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><KeyRound aria-hidden="true" /> Invités par e-mail</summary>
    {open && <Directory {...props} />}
  </details>;
}
