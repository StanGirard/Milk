import { useEffect, useRef, useState, type FormEvent } from "react";
import { request, useAction } from "./api.js";
import { Dialog, Failure } from "./ui.js";

interface PasswordProps {
  email: string;
  close: (changed: boolean) => void;
}

export function PasswordDialog({ email, close }: PasswordProps) {
  const { run, pending, error, clearError } = useAction();
  const [validation, setValidation] = useState("");
  const [changed, setChanged] = useState(false);
  const current = useRef<HTMLInputElement>(null);
  const next = useRef<HTMLInputElement>(null);
  const confirmation = useRef<HTMLInputElement>(null);
  const done = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (changed) done.current?.focus();
    else current.current?.focus();
  }, [changed]);

  function clearFeedback() {
    setValidation("");
    clearError();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const currentPassword = String(fields.get("currentPassword"));
    const newPassword = String(fields.get("newPassword"));
    if (newPassword.normalize("NFKC") === currentPassword.normalize("NFKC")) {
      setValidation("Choisissez un mot de passe différent de l’actuel.");
      next.current?.focus();
      return;
    }
    if (fields.get("confirmation") !== newPassword) {
      setValidation("Les deux nouveaux mots de passe ne correspondent pas.");
      confirmation.current?.focus();
      return;
    }
    void run(async () => {
      await request("/password", "POST", { currentPassword, newPassword });
      setChanged(true);
    }, "Modification impossible. Vérifiez les champs et réessayez.");
  }

  return (
    <Dialog title="Changer mon mot de passe" close={() => close(changed)} busy={pending}>
      {changed ? (
        <div className="stack">
          <p role="status">
            Mot de passe modifié. Cette session reste ouverte. Vos autres sessions sont fermées et
            vos jetons CLI ont été révoqués.
          </p>
          <button ref={done} className="button primary" onClick={() => close(true)}>
            Terminé
          </button>
        </div>
      ) : (
        <form onSubmit={submit} onInput={clearFeedback}>
          <p>
            Cette session restera ouverte. Vous devrez vous reconnecter sur vos autres appareils.
            Tous vos jetons CLI seront révoqués.
          </p>
          <input type="hidden" name="username" autoComplete="username" value={email} />
          <label>
            Mot de passe actuel
            <input
              ref={current}
              data-autofocus
              type="password"
              name="currentPassword"
              autoComplete="current-password"
              required
              maxLength={128}
              readOnly={pending}
            />
          </label>
          <label>
            Nouveau mot de passe
            <input
              ref={next}
              type="password"
              name="newPassword"
              autoComplete="new-password"
              aria-describedby="password-length"
              required
              minLength={8}
              maxLength={128}
              readOnly={pending}
            />
          </label>
          <small id="password-length">De 8 à 128 caractères.</small>
          <label>
            Confirmer le nouveau mot de passe
            <input
              ref={confirmation}
              type="password"
              name="confirmation"
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={128}
              readOnly={pending}
            />
          </label>
          <Failure error={validation || error} />
          <button className="button primary" disabled={pending}>
            {pending ? "Modification en cours…" : "Enregistrer le mot de passe"}
          </button>
        </form>
      )}
    </Dialog>
  );
}
