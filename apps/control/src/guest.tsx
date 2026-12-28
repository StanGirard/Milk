import { useState } from "react";
import { ArrowRight, MailCheck } from "lucide-react";
import { useAction } from "./api.js";
import { call, useLoad } from "./panels/api.js";
import { Player } from "./panels/Player.js";
import { Brand, Failure, Loading } from "./ui.js";

export default function Guest({ slug, ticket }: { slug: string; ticket?: string }) {
  const { data, error, retry } = useLoad(signal => call("guestSession", { slug }, {}, signal));
  const [sent, setSent] = useState("");
  const [confirmation, setConfirmation] = useState(ticket);
  const change = useAction();
  if (!data) return <Loading page error={error} retry={retry} />;
  if (data.session && !confirmation) {
    return <Player slug={slug} guest={data.session} user={data.session.user}
      isAdmin={false} navigate={url => location.assign(url)} refresh={retry} />;
  }
  return <main className="auth guest-entry">
    <title>{slug + " · Accès invité"}</title>
    <Brand />
    <small>Accès invité · {slug}</small>
    {confirmation ? <>
      <h1>Ouvrir l’application</h1>
      <p>Ce lien personnel ouvre une session de 12 heures sur cet appareil.</p>
      <button className="button primary" disabled={change.pending} onClick={() => change.run(async () => {
        await call("guestEnter", { slug }, { ticket: confirmation });
        setConfirmation(undefined);
        retry();
      }, "Ce lien est invalide, expiré ou déjà utilisé. Demandez un nouveau lien.")}>
        {change.pending ? "Connexion…" : "Confirmer la connexion"} <ArrowRight />
      </button>
      <button className="text-link" disabled={change.pending} onClick={() => {
        change.clearError();
        setConfirmation(undefined);
      }}>Demander un autre lien</button>
    </> : sent ? <>
      <MailCheck aria-hidden="true" />
      <h1>Consultez votre messagerie</h1>
      <p role="status">Si <strong>{sent}</strong> a accès à cette application, vous recevrez un lien à usage unique, valable 15 minutes.</p>
      <button className="text-link" onClick={() => setSent("")}>Saisir une autre adresse</button>
    </> : <>
      <h1>Se connecter par e-mail</h1>
      <p>Utilisez l’adresse autorisée par le propriétaire de cette application.</p>
      <form onSubmit={event => {
        event.preventDefault();
        const email = String(new FormData(event.currentTarget).get("email"));
        void change.run(async () => {
          await call("guestRequest", { slug }, { email });
          setSent(email);
        }, "Impossible de demander un lien. Réessayez dans quelques minutes.");
      }}>
        <label>Adresse e-mail <input name="email" type="email" autoComplete="email" maxLength={254} required /></label>
        <button className="button primary" disabled={change.pending}>
          {change.pending ? "Envoi…" : "Recevoir mon lien"} <ArrowRight />
        </button>
      </form>
    </>}
    <Failure error={change.error} />
    <a className="text-link" href={"/apps/" + slug}>Utiliser mon compte Milk</a>
  </main>;
}
