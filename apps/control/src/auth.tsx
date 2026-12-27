import { useState, type FormEvent } from "react";
import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { request, useAction } from "./api.js";
import { Cover } from "./art.js";
import { Brand, Failure } from "./ui.js";
import type { Me } from "./model.js";

interface AuthProps {
  invitation?: string;
  signedIn?: string;
  onSuccess: (me: Me) => void;
}

export function Auth({ invitation, signedIn, onSuccess }: AuthProps) {
  const joining = invitation !== undefined;
  const [visible, setVisible] = useState(false);
  const { pending, error, run } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    void run(
      async () => {
        const me = joining
          ? await request<Me>("/join", "POST", { ...fields, token: invitation })
          : await request<Me>("/login", "POST", fields);
        if (!me.user) throw new Error();
        onSuccess(me);
      },
      joining
        ? "Inscription impossible. Vérifiez l’adresse invitée et le mot de passe, ou demandez un nouveau lien."
        : "Connexion impossible. Vérifiez votre adresse e-mail et votre mot de passe.",
    );
  }

  return (
    <main className="auth">
      <Brand />
      <div className="fan" aria-hidden="true">
        <Cover slug="pistes" />
        <Cover slug="point-du-matin" />
        <Cover slug="signal" miniature />
      </div>
      <h1>{joining ? "Rejoindre Milk" : "Se connecter"}</h1>
      {invitation === "" ? (
        <p>
          Ce lien est incomplet. Rouvrez l’invitation reçue ou demandez un nouveau lien à votre
          administrateur.
        </p>
      ) : signedIn ? (
        <>
          <p>
            Vous êtes connecté avec {signedIn}. Déconnectez-vous pour utiliser cette invitation avec un
            nouveau compte.
          </p>
          <button
            className="button primary"
            disabled={pending}
            onClick={() =>
              run(async () => {
                await request("/logout", "POST");
                onSuccess({ user: null, isAdmin: false });
              }, "La déconnexion a échoué.")
            }
          >
            Se déconnecter
          </button>
        </>
      ) : (
        <form onSubmit={submit}>
          {joining && (
            <label>
              Nom complet
              <input name="name" required autoComplete="name" pattern=".*\S.*" />
            </label>
          )}
          <label>
            Adresse e-mail
            <input name="email" type="email" autoComplete="username" required />
          </label>
          <div className="password-field">
            <label htmlFor="password">Mot de passe</label>
            <span className="password">
              <input
                id="password"
                name="password"
                type={visible ? "text" : "password"}
                required
                autoComplete={joining ? "new-password" : "current-password"}
              />
              <button
                type="button"
                className="icon-button"
                onClick={() => setVisible(!visible)}
                aria-label={visible ? "Masquer le mot de passe" : "Afficher le mot de passe"}
              >
                {visible ? <EyeOff /> : <Eye />}
              </button>
            </span>
          </div>
          <button disabled={pending} className="button primary">
            {pending ? "Un instant…" : joining ? "Créer mon compte" : "Se connecter"} <ArrowRight />
          </button>
        </form>
      )}
      <Failure error={error} />
      {joining ? (
        <a className="text-link" href="/login">
          Retour à la connexion
        </a>
      ) : (
        <p>Première visite ? Ouvrez le lien d’invitation envoyé par votre administrateur.</p>
      )}
    </main>
  );
}
