import { appRoute, demoQuery } from "./routes.js";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight } from "lucide-react";
import { leave, request, useAction } from "./api.js";
import { Recovery } from "./recovery.js";
import { Brand, Entry, Failure, Loading, PasswordInput } from "./ui.js";
import type { Me } from "../../../packages/core/src/index.js";
import { googleFailed, googleSignIn } from "./google.js";
import { OrganizationScope, selectOrganization, useOptions, useOrganization } from "./organizations.js";

interface AuthProps {
  invitation?: string;
  signedIn?: string;
  expired?: boolean;
  onSuccess: (me: Me) => void | Promise<void>;
}

const registering = () => /^\/register\/?$/.test(location.pathname);

function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" width="18" height="18">
      <path fill="#ea4335" d="M24 9.5c3.5 0 6.7 1.2 9.2 3.6l6.9-6.9C35.9 2.4 30.5 0 24 0 14.6 0 6.5 5.4 2.6 13.2l8 6.2C12.4 13.7 17.7 9.5 24 9.5z" />
      <path fill="#4285f4" d="M47 24.5c0-1.6-.2-3.1-.4-4.5H24v9h12.9c-.6 3-2.3 5.5-4.8 7.2l7.7 6C44.4 38 47 31.8 47 24.5z" />
      <path fill="#fbbc05" d="M10.5 28.6A14.5 14.5 0 0 1 9.8 24c0-1.6.3-3.1.8-4.6l-8-6.2A24 24 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8l7.9-6.2z" />
      <path fill="#34a853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.2 1.5-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-8 6.2C6.5 42.6 14.6 48 24 48z" />
    </svg>
  );
}

export function Auth(props: AuthProps) {
  const form = <AuthForm {...props} />;
  return props.signedIn ? <OrganizationScope>{form}</OrganizationScope> : form;
}

function AuthForm({ invitation, signedIn, expired, onSuccess }: AuthProps) {
  const application = appRoute(location.pathname);
  const joining = invitation !== undefined;
  const options = useOptions();
  const organization = useOrganization();
  const [alternate, setAlternate] = useState(registering);
  const register = !joining && alternate && !!options?.signup;
  const create = joining ? !alternate : register;
  const [forgot, setForgot] = useState<string>();
  const { pending, error, run, clearError } = useAction();
  const form = useRef<HTMLFormElement>(null);
  const ownPage = !joining && /^\/(login|register)\/?$/.test(location.pathname);
  // Signup has its own address, so Back returns to sign-in.
  useEffect(() => {
    if (!ownPage) return;
    const sync = () => setAlternate(registering());
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [ownPage]);
  function toggle() {
    clearError();
    setAlternate(!alternate);
    if (ownPage) history.pushState(null, "", (alternate ? "/login" : "/register") + demoQuery(location.search));
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    void run(
      async () => {
        const path = register ? "/register" : create ? "/join" : "/login";
        const body = joining && create ? { ...fields, token: invitation } : fields;
        const [response, { MeSchema }] = await Promise.all([
          request(path, "POST", body), import("./account-validation.js"),
        ]);
        const me = MeSchema.parse(response);
        if (!me.user) throw new Error();
        if (joining && create) return leave(() => location.replace("/"));
        await onSuccess(me);
      },
      register ? "Inscription impossible. Vérifiez vos informations ou connectez-vous à votre compte."
      : joining && create
        ? "Inscription impossible. Vérifiez l’adresse invitée et le mot de passe, ou demandez un nouveau lien."
        : "Connexion impossible. Vérifiez votre adresse e-mail et votre mot de passe.",
    );
  }

  const heading = joining ? "Rejoindre Milk" : register ? "Créer mon organisation" : "Se connecter";
  // Wait for the available methods rather than move the form under the pointer.
  if (options === undefined) return <Loading page error="" retry={() => {}} />;
  if (forgot !== undefined) return <Recovery email={forgot} back={() => setForgot(undefined)} />;
  return (
    <Entry>
      <title>{(joining ? "Invitation" : register ? heading : "Connexion") + " · Milk"}</title>
      <Brand href={ownPage && options?.signup ? "/" : undefined} />
      <h1>{heading}</h1>
      {!signedIn && invitation !== "" && (
        <p className="intro">{joining
          ? "Utilisez l’adresse qui a reçu votre invitation."
          : register ? "Donnez un nom à votre espace. Vous pourrez ensuite y inviter votre équipe."
            : application ? "Application privée. Connectez-vous avec le compte Milk autorisé à l’ouvrir." : "Retrouvez les applications de votre équipe."}</p>
      )}
      {expired && !signedIn && !joining && !register && !error && (
        <p role="alert" className="callout">Votre session a expiré. Reconnectez-vous pour reprendre où vous en étiez.</p>
      )}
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
                await onSuccess({ user: null, isAdmin: false });
              }, "La déconnexion a échoué.")
            }
          >
            Se déconnecter
          </button>
        </>
      ) : (
        <form ref={form} onSubmit={submit}>
          {options?.google && (
            <>
              <button type="button" className="button" disabled={pending}
                onClick={() => run(() => googleSignIn(invitation), "Connexion Google indisponible. Réessayez.")}>
                <GoogleMark />Continuer avec Google
              </button>
              <small className="divider">ou par e-mail</small>
            </>
          )}
          {register && (
            <label>Nom de l’organisation
              <input name="organization" maxLength={120} required autoComplete="organization" placeholder="Studio Lumière" pattern=".*\S.*" />
            </label>
          )}
          {create && (
            <label>
              Pseudo
              <input name="name" maxLength={120} required autoComplete="nickname" placeholder="Camille" pattern=".*\S.*" />
            </label>
          )}
          <label>
            Adresse e-mail
            <input name="email" type="email" placeholder="camille@exemple.fr" autoComplete="username" required />
          </label>
          <div className="password-field">
            <label htmlFor="password">Mot de passe</label>
            <PasswordInput
              key={create ? "new" : "current"}
              id="password"
              name="password"
              required
              minLength={create ? 8 : undefined}
              maxLength={create ? 128 : undefined}
              aria-describedby={create ? "password-help" : undefined}
              autoComplete={create ? "new-password" : "current-password"}
            />
          </div>
          {create && <small id="password-help">De 8 à 128 caractères.</small>}
          <button disabled={pending} className="button primary">
            {pending ? "Un instant…" : register ? "Créer mon organisation" : joining && create ? "Créer mon compte" : "Se connecter"} <ArrowRight />
          </button>
          {!create && options?.email && (
            <button type="button" className="text-link forgot" disabled={pending}
              onClick={() => {
                clearError();
                setForgot(String(new FormData(form.current!).get("email")));
              }}>Mot de passe oublié ?</button>
          )}
        </form>
      )}
      <Failure error={error} />
      {application?.panel === "player" && !application.previewRevisionId && (
        <a className="text-link" href={"/acces/" + application.slug}>Je suis invité par e-mail</a>
      )}
      {!signedIn && invitation !== "" && (joining || options?.signup) && (
        <button className="text-link auth-link alternate" disabled={pending} onClick={toggle}>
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
    </Entry>
  );
}
