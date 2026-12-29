import { useState } from "react";
import { ArrowRight, LockKeyhole } from "lucide-react";
import { Brand, Entry, Failure, PasswordInput } from "../ui.js";
import { call, FailureResponse, message } from "./api.js";

export function VisitorGate({ slug, unlock, login }: {
  slug: string; unlock(): void; login?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <Entry guest>
    <title>Lien protégé · Milk</title>
    <Brand href="/" />
    <small className="visitor-lock"><LockKeyhole /> Lien protégé</small>
    <h1>Ouvrir cette application</h1>
    <p>Saisissez le mot de passe transmis avec le lien. L’accès en lecture seule dure 12 heures sur cet appareil.</p>
    <form method="post" onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      const form = event.currentTarget;
      const password = String(new FormData(form).get("access"));
      form.reset();
      setError("");
      setBusy(true);
      try {
        await call("unlockPublic", { slug }, { password });
        unlock();
      } catch (reason) {
        const status = reason instanceof FailureResponse && reason.status;
        setError(status === 401 ? "Mot de passe incorrect. Réessayez." :
          status === 429 ? "Trop de tentatives. Réessayez dans une minute." :
          status === 404 ? "Le partage de ce lien a changé. Rechargez la page." : message(reason));
        setBusy(false);
        form.querySelector("input")?.focus();
      }
    }}>
      <div className="password-field">
        <label htmlFor="access">Mot de passe du lien</label>
        <PasswordInput id="access" name="access" maxLength={128} required readOnly={busy}
          autoComplete="off" autoFocus aria-invalid={!!error} />
      </div>
      <Failure error={error} />
      <button className="button primary" disabled={busy}>
        {busy ? "Vérification…" : "Ouvrir l’application"} <ArrowRight />
      </button>
    </form>
    {login && <button className="text-link" disabled={busy} onClick={login}>Utiliser mon compte Milk</button>}
  </Entry>;
}
