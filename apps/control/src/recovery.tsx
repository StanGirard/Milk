import { useState, type FormEvent } from "react";
import "./policy.js";
import { request, useAction } from "./api.js";
import { Brand, Entry, Failure, PasswordInput } from "./ui.js";

export function Recovery({ token, email, back }: { token?: string; email?: string; back?: () => void }) {
  const [renewing, setRenewing] = useState(false);
  const resetting = token !== undefined && !renewing;
  const [done, setDone] = useState(false);
  const { pending, error, run, clearError } = useAction();
  const heading = resetting ? "Nouveau mot de passe" : "Mot de passe oublié";
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    void run(async () => {
      const result = resetting
        ? await request("/password/reset", "POST", { newPassword: fields.newPassword, token })
        : await request("/password/request", "POST", { email: fields.email });
      const { OkSchema } = await import("../../../packages/core/src/api.js");
      OkSchema.parse(result);
      setDone(true);
    }, resetting
      ? "Ce lien est invalide, expiré ou déjà utilisé. Demandez un nouveau lien."
      : "Vérifiez votre adresse e-mail et réessayez.");
  }

  return (
    <Entry>
      <title>{heading + " · Milk"}</title>
      <Brand />
      <h1>{heading}</h1>
      {resetting && token === "" ? (
        <p>Ce lien est incomplet. Rouvrez l’e-mail reçu ou demandez un nouveau lien.</p>
      ) : done ? (
        <>
          <p role="status">{resetting
            ? "Votre mot de passe a été modifié. Reconnectez-vous pour accéder à vos applications."
            : "Si cette adresse correspond à un compte avec mot de passe, vous recevrez un lien valable 15 minutes."}</p>
          {resetting && <a className="button primary" href="/login">Se connecter</a>}
        </>
      ) : (
        <form onSubmit={submit}>
          {resetting ? (
            <>
              <div className="password-field">
                <label htmlFor="new-password">Choisissez un mot de passe de 8 à 128 caractères</label>
                <PasswordInput id="new-password" name="newPassword" autoComplete="new-password"
                  minLength={8} maxLength={128} required />
              </div>
              <small>Vos autres sessions seront fermées et tous vos jetons CLI seront révoqués.</small>
            </>
          ) : (
            <label>Adresse e-mail de votre compte
              <input type="email" name="email" autoComplete="username" required maxLength={254} defaultValue={email} />
            </label>
          )}
          <Failure error={error} />
          <button className="button primary" disabled={pending}>
            {pending ? "Un instant…" : resetting ? "Enregistrer mon mot de passe" : "Recevoir un lien"}
          </button>
        </form>
      )}
      {resetting && !done && (token === "" || error) && (
        <button className="button" disabled={pending} onClick={() => { clearError(); setRenewing(true); }}>
          Demander un nouveau lien
        </button>
      )}
      {!(resetting && done) && (back
        ? <button className="text-link auth-link" disabled={pending} onClick={back}>Retour à la connexion</button>
        : <a className="text-link" href="/login">Retour à la connexion</a>)}
    </Entry>
  );
}
