import { Component, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Check, Copy, Eye, EyeOff, X } from "lucide-react";
import { currentPath } from "./navigation.js";
import { appRoute } from "./routes.js";

export function Drop() {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 38" width="30" height="36" fill="currentColor">
      <path
        fillRule="evenodd"
        d="M19 1C17 8 1 14 1 24a14.5 13 0 0 0 29 0C30 17 24 6 19 1ZM6 24c.5-4 4-7 7-8-2 3-3 5-3 8 0 2 1 4 0 5s-4-1-4-5Z"
      />
    </svg>
  );
}

export function Brand({ href }: { href?: string }) {
  const mark = <><Drop />milk</>;
  return href ? <a className="brand" href={href} aria-label="Accueil Milk">{mark}</a> : <span className="brand">{mark}</span>;
}

const smallDairy = new URL("./laiterie-small.avif", import.meta.url).href;
const dairy = new URL("./laiterie.avif", import.meta.url).href;

// Invitation, sign-in, recovery and guest links share one responsive frame.
export function Entry({ children, guest = false }: { children: ReactNode; guest?: boolean }) {
  return (
    <main className="entry">
      <div className={guest ? "auth guest-entry" : "auth"}>{children}</div>
      <picture className="entry-art" aria-hidden="true">
        <source media="(max-width: 799px)" srcSet={smallDairy} />
        <img src={dairy} width="1122" height="1402" alt="" decoding="async" />
      </picture>
    </main>
  );
}

// Appears only when loading takes long enough to notice.
export function Loading({ error, retry, page = false }: { error: string; retry: () => void; page?: boolean }) {
  if (error)
    return (
      <div className="panel notice" role="alert">
        <p>{error}</p>
        <button className="button" onClick={retry}>
          Réessayer
        </button>
      </div>
    );
  // Session, organization, guest and public access checks can each render
  // this fallback before the frame opens. Keep the player free of the logo.
  if (page && (appRoute(currentPath())?.panel === "player" || currentPath().startsWith("/acces/"))) {
    return <div className="player-loading" role="status">Chargement…</div>;
  }
  return (
    <div className={page ? "splash" : "panel notice loading"} role="status">
      {page && <Drop />}
      <span className={page ? "sr" : undefined}>Chargement…</span>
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

export class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Entry>
        <Brand />
        <h1>Un problème est survenu</h1>
        <p>Cette page n’a pas pu s’afficher. Vos applications et vos données ne sont pas touchées.</p>
        <button className="button primary" onClick={() => location.reload()}>
          Recharger la page
        </button>
        <a className="text-link" href="/">Mes applications</a>
      </Entry>
    );
  }
}

export function Dialog({
  title,
  close,
  children,
  busy = false,
  stage,
}: {
  title: string;
  close?: () => void;
  children: ReactNode;
  busy?: boolean;
  // Change it when a step replaces the control that had focus.
  // Each step can mark the control to focus with data-autofocus.
  stage?: unknown;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const entered = useRef<{ stage: unknown }>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  // Controls are disabled while busy, so wait for the action to end. This also
  // recovers the focus a disabled submit button dropped.
  useLayoutEffect(() => {
    if (busy) return;
    const dialog = ref.current!;
    const lost = document.activeElement === dialog || !dialog.contains(document.activeElement);
    if (entered.current && entered.current.stage === stage && !lost) return;
    entered.current = { stage };
    const target = dialog.querySelector<HTMLElement>("[data-autofocus]")
      ?? (lost ? dialog.querySelector<HTMLElement>("button:not(:disabled)") : null);
    target?.focus();
  }, [stage, busy]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close?.();
      }}
    >
      <div className="row dialog-title">
        <h2 id={heading}>{title}</h2>
        {close && (
          <button className="icon-button" disabled={busy} aria-label="Fermer" onClick={close}>
            <X />
          </button>
        )}
      </div>
      {children}
    </dialog>
  );
}

// A refreshed list can remove the control that had focus. Fall back to its heading.
export function useFocusAfterRefresh<T extends HTMLElement>(data: unknown) {
  const ref = useRef<T>(null);
  const seen = useRef(false);
  useEffect(() => {
    if (data === undefined) return;
    if (seen.current && document.activeElement === document.body) ref.current?.focus({ preventScroll: true });
    seen.current = true;
  }, [data]);
  return ref;
}

// Use shown to keep a secret out of the page while it stays in the copied text.
export function CopyLine({ value, label, shown = value, autoFocus = false }: {
  value: string; label: string; shown?: string; autoFocus?: boolean;
}) {
  const [status, setStatus] = useState<"copied" | "failed">();
  useEffect(() => {
    if (status !== "copied") return;
    const timer = window.setTimeout(() => setStatus(undefined), 4000);
    return () => window.clearTimeout(timer);
  }, [status]);
  useEffect(() => setStatus(undefined), [value]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }
  return (
    <div>
      <div className="copy row">
        <code>{status === "failed" ? value : shown}</code>
        <small role="status">{status === "copied" && "Copié"}</small>
        <button className="icon-button" type="button" aria-label={`Copier ${label}`} title="Copier"
          data-autofocus={autoFocus || undefined} onClick={copy}>
          {status === "copied" ? <Check /> : <Copy />}
        </button>
      </div>
      {status === "failed" && <small role="alert">Sélectionnez le texte pour le copier manuellement.</small>}
    </div>
  );
}

export function PasswordInput(props: Omit<ComponentProps<"input">, "type">) {
  const [visible, setVisible] = useState(false);
  return (
    <span className="password">
      <input {...props} type={visible ? "text" : "password"} />
      <button
        type="button"
        className="icon-button"
        onClick={() => setVisible(!visible)}
        aria-label={visible ? "Masquer le mot de passe" : "Afficher le mot de passe"}
      >
        {visible ? <EyeOff /> : <Eye />}
      </button>
    </span>
  );
}
