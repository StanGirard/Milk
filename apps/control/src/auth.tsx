import { useState, type FormEvent } from "react";
import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { request, useAction } from "./api.js";
import { Recovery } from "./recovery.js";
import { Cover } from "./art.js";
import { Brand, Failure } from "./ui.js";
import { MeSchema, type Me } from "../../../packages/core/src/index.js";
import { googleFailed, googleSignIn } from "./google.js";
import { selectOrganization, useOptions, useOrganization } from "./organizations.js";

interface AuthProps {
  invitation?: string;
  signedIn?: string;
  onSuccess: (me: Me) => void;
}

export function Auth({ invitation, signedIn, onSuccess }: AuthProps) {
  const joining = invitation !== undefined;
  const options = useOptions();
  const organization = useOrganization();
  const [alternate, setAlternate] = useState(() => /^\/register\/?$/.test(location.pathname));
  const register = !joining && alternate && options?.signup;
  const create = joining ? !alternate : register;
  const [forgot, setForgot] = useState(false);
  const [visible, setVisible] = useState(false);
  const { pending, error, run, clearError } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    void run(
      async () => {
        const path = register ? "/register" : create ? "/join" : "/login";
        const body = joining && create ? { ...fields, token: invitation } : fields;
        const me = MeSchema.parse(await request(path, "POST", body));
        if (!me.user) throw new Error();
        if (joining && create) location.replace("/");
        else onSuccess(me);
      },
      register ? "Inscription impossible. Vérifiez vos informations ou connectez-vous à votre compte."
      : joining && create
        ? "Inscription impossible. Vérifiez l’adresse invitée et le mot de passe, ou demandez un nouveau lien."
        : "Connexion impossible. Vérifiez votre adresse e-mail et votre mot de passe.",
    );
  }

  if (forgot) return <Recovery back={() => setForgot(false)} />;
  return (
    <main className="auth">
      <Brand />
      <div className="fan" aria-hidden="true">
        <Cover slug="pistes" />
        <Cover slug="point-du-matin" />
        <Cover slug="signal" miniature />
      </div>
      <h1>{joining ? "Rejoindre Milk" : register ? "Créer mon organisation" : "Se connecter"}</h1>
      {googleFailed && !signedIn && <Failure error="La connexion Google a échoué. Réessayez ou utilisez votre mot de passe." />}
      {invitation === "" ? (
        <p>
          Ce lien est incomplet. Rouvrez l’invitation reçue ou demandez un nouveau lien à votre
          administrateur.
        </p>
      ) : signedIn ? (
        <>
          <p>
            Vous êtes connecté avec <strong>{signedIn}</strong>.
            {organization ? " Acceptez pour ouvrir l’organisation qui vous invite." : " Déconnectez-vous pour créer un nouveau compte."}
          </p>
          {organization && (
            <button className="button primary" disabled={pending} onClick={() =>
              run(() => selectOrganization("/invites/accept", { token: invitation }),
                "Invitation refusée. Vérifiez le compte invité ou demandez un nouveau lien.")
            }>Accepter l’invitation</button>
          )}
          <button
            className="text-link auth-link"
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
          {options?.google && (
            <>
              <button type="button" className="button" disabled={pending}
                onClick={() => run(() => googleSignIn(invitation), "Connexion Google indisponible. Réessayez.")}>
                Continuer avec Google
              </button>
              <small className="divider">ou par e-mail</small>
            </>
          )}
          {register && (
            <label>Nom de l’organisation
              <input name="organization" maxLength={120} required autoComplete="organization" pattern=".*\S.*" />
            </label>
          )}
          {create && (
            <label>
              Nom complet
              <input name="name" maxLength={120} required autoComplete="name" pattern=".*\S.*" />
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
                minLength={create ? 8 : undefined}
                maxLength={create ? 128 : undefined}
                autoComplete={create ? "new-password" : "current-password"}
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
          {create && <small>Choisissez un mot de passe de 8 à 128 caractères.</small>}
          <button disabled={pending} className="button primary">
            {pending ? "Un instant…" : register ? "Créer mon organisation" : joining && create ? "Créer mon compte" : "Se connecter"} <ArrowRight />
          </button>
          {!create && options?.email && (
            <button type="button" className="text-link forgot" disabled={pending}
              onClick={() => { clearError(); setForgot(true); }}>Mot de passe oublié ?</button>
          )}
        </form>
      )}
      <Failure error={error} />
      {!signedIn && invitation !== "" && (joining || options?.signup) && (
        <button className="text-link auth-link" disabled={pending} onClick={() => {
          clearError();
          setVisible(false);
          setAlternate(!alternate);
        }}>
          {create ? "J’ai déjà un compte Milk" : joining ? "Créer un compte avec cette invitation" : "Créer mon organisation"}
        </button>
      )}
      {joining ? (
        <a className="text-link" href="/login">
          Retour à la connexion
        </a>
      ) : (
        <p>{register ? "Vous serez administrateur de votre organisation."
          : "Pour rejoindre une équipe, ouvrez le lien d’invitation envoyé par votre administrateur."}</p>
      )}
    </main>
  );
}
