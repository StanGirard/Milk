import { useState, type ReactNode } from "react";
import { Dialog, Failure } from "../ui.js";
import { message } from "./api.js";

export const date = (timestamp: string) =>
  new Date(timestamp).toLocaleString("fr-FR", {
    dateStyle: "medium",
    timeStyle: "short",
  });

export function useMutation() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

export function Confirm({
  label,
  title,
  action,
  children,
  danger = false,
  primary = false,
}: {
  label: string;
  title: string;
  action: () => Promise<void>;
  children: ReactNode;
  danger?: boolean;
  primary?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={danger ? "button danger" : primary ? "button primary" : "button"} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && (
        <Confirmation
          title={title}
          close={() => setOpen(false)}
          label={label}
          action={action}
          danger={danger}
        >
          {children}
        </Confirmation>
      )}
    </>
  );
}

function Confirmation({
  label,
  title,
  action,
  children,
  danger,
  close,
}: Parameters<typeof Confirm>[0] & { close: () => void }) {
  const { busy, error, run } = useMutation();
  return (
    <Dialog title={title} close={close} busy={busy}>
      {children}
      <Failure error={error} />
      <div className="actions">
        <button className="button" data-autofocus disabled={busy} onClick={close}>
          Annuler
        </button>
        <button
          className={danger ? "button destructive" : "button primary"}
          disabled={busy}
          onClick={() =>
            run(async () => {
              await action();
              close();
            })
          }
        >
          {busy ? "Un instant…" : label}
        </button>
      </div>
    </Dialog>
  );
}
