import { useState, type FormEvent } from "react";
import { KeyRound, Unplug } from "lucide-react";
import type { Connector, Output } from "../../../../packages/core/src/index.js";
import { Dialog, Failure } from "../ui.js";
import { call } from "./api.js";
import { Confirm, date, useMutation } from "./shared.js";

type Done = (notice: string) => void;
export function PersonalAccounts({ data, done: saved }: {
  data: Required<Output<"connections">> & { connectors: Connector[] }; done: Done;
}) {
  const [dialog, setDialog] = useState<Connector>();
  function done(text: string) {
    setDialog(undefined);
    saved(text);
  }
  return <section id="comptes" className="api-personal">
    <h2>Mes comptes personnels</h2>
    <p>Lorsqu’une application demande votre compte, vous pouvez l’associer ici. Vous seul pourrez utiliser ce jeton.</p>
    {!data.connectors.length && <small>Aucun compte à connecter.</small>}

    <div className="connector-list">
      {data.connectors.map((connector) => {
        const disabled = connector.available === false;
        const account = data.connections.find((c) => c.connector === connector.id);
        const inactive = data.inactive.includes(connector.id);
        return (
          <article key={connector.id} className="sheet">
            <div className="row flow">
              <div className="app-identity">
                <span className="connector-symbol">{account ? <KeyRound /> : <Unplug />}</span>
                <div>
                  <h2>{connector.name}</h2>
                  <small>{connector.id}</small>
                </div>
              </div>
              <span className={!disabled && !inactive && account ? "tag live" : "tag"}>
                {disabled ? "Désactivé" : inactive ? "À reconnecter" : account ? "Jeton enregistré" : "Non connecté"}
              </span>
            </div>
            {(disabled || inactive) && (
              <p>
                {disabled && "L’administration a désactivé ce connecteur. "}
                {inactive && "Votre jeton enregistré est inutilisable avec la configuration actuelle."}
              </p>
            )}
            <details>
              <summary>Opérations autorisées ({connector.tools.length})</summary>
              {connector.tools.map((tool) => (
                <small key={tool}>
                  <code>{tool}</code>
                </small>
              ))}
            </details>
            {account && <small>Mis à jour le {date(account.updatedAt)}</small>}
            <div className="actions">
              {(account || inactive) && (
                <Confirm
                  label="Révoquer"
                  title="Révoquer la connexion ?"
                  danger
                  action={async () => {
                    await call("disconnect", { connector: connector.id }, {});
                    done("Connexion révoquée.");
                  }}
                >
                  <p>Le jeton enregistré pour {connector.name} sera supprimé pour toutes vos applications.</p>
                </Confirm>
              )}
              {!disabled && (
                <button className="button" onClick={() => setDialog(connector)}>
                  {account || inactive ? "Remplacer" : "Connecter"}
                </button>
              )}
            </div>
          </article>
        );
      })}
    </div>
    {dialog && <Attach connector={dialog} close={() => setDialog(undefined)} done={done}
      replace={data.inactive.includes(dialog.id) || data.connections.some(c => c.connector === dialog.id)} />}
  </section>;
}

type Modal = { close: () => void; done: Done };

function takeToken(form: HTMLFormElement) {
  const field = form.querySelector<HTMLInputElement>('input[type="password"]')!;
  const value = field.value;
  field.value = "";
  return value;
}

function Attach({ connector, replace, close, done }: Modal & { connector: Connector; replace: boolean }) {
  const { run, busy, error } = useMutation();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = takeToken(event.currentTarget);
    void run(async () => {
      await call("connect", { connector: connector.id }, { credentials: { token } });
      done("Connexion enregistrée.");
    });
  }
  return (
    <Dialog title={connector.name} close={close} busy={busy}>
      <form autoComplete="off" onSubmit={submit}>
        <p>
          Ce jeton est réservé à votre compte pour {connector.id}.
          {replace && " Il remplacera le jeton actuel dans toutes vos applications."}
        </p>
        <label>
          Jeton personnel
          <input data-autofocus required type="password" autoComplete="off" disabled={busy} />
        </label>
        <Failure error={error} />
        <button className="button primary" disabled={busy}>
          {busy ? "Un instant…" : replace ? "Confirmer le remplacement" : "Confirmer la connexion"}
        </button>
      </form>
    </Dialog>
  );
}
