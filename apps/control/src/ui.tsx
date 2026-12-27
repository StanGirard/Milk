import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, X } from "lucide-react";

export function Brand() {
  return (
    <span className="brand">
      <svg aria-hidden="true" viewBox="0 0 32 38" width="30" height="36" fill="currentColor">
        <path
          fillRule="evenodd"
          d="M19 1C17 8 1 14 1 24a14.5 13 0 0 0 29 0C30 17 24 6 19 1ZM6 24c.5-4 4-7 7-8-2 3-3 5-3 8 0 2 1 4 0 5s-4-1-4-5Z"
        />
      </svg>
      milk
    </span>
  );
}

export function Loading({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div className="panel notice" role="status">
      {error ? (
        <>
          <p>{error}</p>
          <button className="button" onClick={retry}>
            Réessayer
          </button>
        </>
      ) : (
        "Chargement…"
      )}
    </div>
  );
}

export function Failure({ error }: { error: string }) {
  return error ? (
    <p role="alert" className="danger">
      {error}
    </p>
  ) : null;
}

export function Dialog({
  title,
  close,
  children,
  busy = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="row">
        <h2 id="dialog-title">{title}</h2>
        <button className="icon-button" disabled={busy} aria-label="Fermer" onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function CopyLine({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 4000);
    return () => window.clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("Copié");
    } catch {
      setStatus("Sélectionnez le texte pour le copier manuellement.");
    }
  }
  return (
    <div>
      <div className="copy row">
        <code>{value}</code>
        <button className="icon-button" aria-label={`Copier ${label}`} onClick={copy}>
          {status === "Copié" ? <Check /> : <Copy />}
        </button>
      </div>
      <small role="status">{status}</small>
    </div>
  );
}
