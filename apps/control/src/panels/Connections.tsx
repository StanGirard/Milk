import "./panels.css";
import { localDemo } from "./local.js";
import { useState, type FormEvent } from "react";
import { KeyRound, Plus, RefreshCw, Unplug, Cable, LockKeyhole } from "lucide-react";
import { routes, type Connector, type ProviderId, type Tool } from "../../../../packages/core/src/index.js";
import type { PanelProps } from "../features.js";
import { Dialog, Failure, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { Providers } from "./IntegrationEditor.js";
import { TeamBuckets } from "./Buckets.js";
import { Install } from "./Install.js";
import { Catalog, IntegrationCard, Requests } from "./IntegrationAccess.js";
import { TeamSenders } from "./Resend.js";
import { SecretEditor, SecretList } from "./Secrets.js";
import { TeamZones } from "./Zones.js";
import { Confirm, date, useMutation } from "./shared.js";

type Done = (notice: string) => void;

export function Connections({ isAdmin }: PanelProps) {
  const { data, error, retry } = useLoad(async (signal) => {
    const [{ connectors }, { connections, inactive = [] }, services] = await Promise.all([
      call("catalog", {}, {}, signal),
      call("connections", {}, {}, signal),
      localDemo ? undefined : call("integrations", {}, {}, signal),
    ]);
    // A project may still reference a connector disabled by its operator.
    // Explain the status on that link without advertising it to new users.
    const referenced = new URLSearchParams(location.search).getAll("personal");
    return { connectors: connectors.filter(c => c.available !== false || referenced.includes(c.id) || inactive.includes(c.id) ||
      connections.some(account => account.connector === c.id)), connections, inactive, services };
  }, { keep: true });
  const [notice, setNotice] = useState("");
  const [creating, create] = useState(false);
  const [dialog, setDialog] = useState<Connector | "import">();
  const [provider, begin] = useState<ProviderId | "select">();
  const [generation, reload] = useState(0);
  const management = data?.services?.management;
  const hasMcp = !!data?.connectors.some(c => c.available !== false);
  function importMcp() {
    begin(undefined);
    setDialog("import");
  }
  function done(text: string) {
    create(false);
    begin(undefined);
    setDialog(undefined);
    setNotice(text);
    reload(i => i + 1);
    retry();
  }
  return (
    <section className="panel workbench connectors">
      <div className="row heading">
        <h1>Connexions</h1>
        <div className="actions">
          <button className="icon-button" aria-label="Actualiser" onClick={() => done("")}>
            <RefreshCw />
          </button>
          {(isAdmin || !!data?.services?.projects?.length) && !localDemo && (
            <>
            <button className="button" disabled={!data?.services} onClick={() => create(true)}><KeyRound /> Ajouter un secret</button>
            <button className="button primary" disabled={!data?.services} onClick={() => begin("select")}>
              <Plus /> Ajouter une connexion
            </button></>
          )}
        </div>
      </div>
      <p className="api-lead">{isAdmin ? "Connectez les services de l’organisation une fois. Choisissez ensuite ce que chaque application peut faire." :
        "Découvrez les services de votre organisation et gérez vos comptes personnels."}</p>
      {!data && <Loading error={error} retry={retry} />}
      {notice && <p role="status">{notice}</p>}
      {localDemo ? <p>Les e-mails et les connexions sont simulés en local. Configurez les services sur votre instance.</p> :
        <>
          {management && <Requests management={management} saved={done} />}
          {data?.services && <section className="sheet team-api" id="api" aria-labelledby="team-api-heading">
            <div className="row flow">
              <h2 id="team-api-heading">Services de l’organisation</h2>
              <small className="trust"><LockKeyhole /> Les clés restent sur le serveur.</small>
            </div>
            {management && !management.integrations.length && <Providers mcp={hasMcp} pick={kind => {
              if (kind === "mcp" && !hasMcp) importMcp();
              else begin(kind);
            }} />}
            {management?.integrations.map(service => <IntegrationCard key={service.id} service={service}
              apps={management.apps} connectors={data.connectors} saved={done} />)}
            {!management && !data.services.actions.length && <p>Un administrateur peut connecter Stripe, une API ou un serveur MCP pour vos applications.</p>}
            {!management && data.services.actions.length > 0 && <div className="api-tags">
              {data.services.actions.map(action => <span className="tag" key={action.name}>
                {action.label} · {action.title}{!action.enabled && " · En pause"}
              </span>)}
            </div>}
            <Catalog actions={data.services.actions} />
          </section>}
          {management && <SecretList secrets={management.secrets} saved={done} />}
          <TeamSenders key={"email-" + generation} admin={isAdmin} />
          <TeamBuckets key={"s3-" + generation} admin={isAdmin} />
        </>}
      {isAdmin && <TeamZones />}
      {data && (data.connectors.length > 0 || isAdmin) && <section id="comptes" className="api-personal">
        <div className="row flow">
          <div>
            <h2>Mes comptes personnels</h2>
            <small>Chaque personne utilise son propre compte quand une app le demande.</small>
          </div>
          {isAdmin && !localDemo && <button className="button" onClick={importMcp}><Plus /> Importer un serveur MCP</button>}
        </div>
        {!data.connectors.length && <div className="api-empty">
          <Cable />
          <small>Aucun connecteur personnel. Importez un serveur MCP si une app doit agir au nom de chaque membre.</small>
        </div>}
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
      </section>}
      {creating && data?.services && <SecretEditor projects={data.services.projects ?? []} admin={!!management}
        close={() => create(false)} saved={done} />}
      {provider && data?.services && <Install connectors={data.connectors} initial={provider === "select" ? undefined : provider}
        projects={data.services.projects ?? []} admin={!!management}
        close={() => begin(undefined)} importMcp={management ? importMcp : undefined} saved={done} />}
      {dialog === "import"
        ? isAdmin && <Import close={() => setDialog(undefined)} done={done} />
        : dialog && (
            <Attach
              connector={dialog}
              close={() => setDialog(undefined)}
              done={done}
              replace={
                !!data && (data.inactive.includes(dialog.id) ||
                  data.connections.some((c) => c.connector === dialog.id))
              }
            />
          )}
    </section>
  );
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

function Import({ close, done }: Modal) {
  const [url, setUrl] = useState("");
  const [tools, setTools] = useState<Tool[]>();
  const [selected, setSelected] = useState<string[]>([]);
  const [invalid, setInvalid] = useState("");
  const { run, busy, error } = useMutation();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (tools && !selected.length) return;
    const form = event.currentTarget;
    const token = takeToken(form);
    const discovery = { url, ...(token && { token }) };
    setInvalid("");
    if (!routes.discover.input.safeParse(discovery).success) {
      setInvalid("Indiquez une adresse HTTPS sans identifiants, paramètres ni fragment.");
      return;
    }
    if (!tools) {
      void run(async () => setTools((await call("discover", {}, discovery)).tools));
      return;
    }
    const fields = new FormData(form);
    const request = {
      ...discovery,
      id: String(fields.get("id")),
      name: String(fields.get("name")).trim(),
      tools: selected,
    };
    void run(async () => {
      await call("registerConnector", {}, request);
      done("Serveur importé. Ajoutez une connexion pour l’équipe ou connectez votre compte personnel.");
    });
  }

  return (
    <Dialog title={tools ? "Approuver les lectures" : "Importer un connecteur"} close={close} busy={busy}
      stage={!!tools}>
      <form onSubmit={submit} autoComplete="off">
        {!tools ? (
          <>
            <p>Utilisez un serveur MCP de confiance. Vérifiez sa destination avant d’envoyer un jeton.</p>
            <label>
              Adresse HTTPS
              <input
                data-autofocus
                type="url"
                placeholder="https://example.org/mcp"
                required
                value={url}
                disabled={busy}
                onChange={(event) => setUrl(event.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            <small>{url}</small>
            {tools.length ? (
              <>
                <label>
                  Nom
                  <input data-autofocus required name="name" disabled={busy} />
                </label>
                <label>
                  Identifiant versionné
                  <input
                    name="id"
                    pattern="[a-z][a-z0-9_\-]*@[1-9][0-9]*"
                    placeholder="recherche@1"
                    required
                    disabled={busy}
                  />
                </label>
                <p>
                  Vérifiez chaque lecture et approuvez sous 10 minutes. La version sera définitive et
                  disponible pour toute l’équipe.
                </p>
                {tools.map((tool) => (
                  <div key={tool.name}>
                    <label className="operation">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={selected.includes(tool.name)}
                        onChange={(event) =>
                          setSelected(
                            event.target.checked
                              ? [...selected, tool.name]
                              : selected.filter((name) => name !== tool.name),
                          )
                        }
                      />
                      {tool.name}
                    </label>
                    <small>{tool.description}</small>
                    <details>
                      <summary>Paramètres</summary>
                      <code>{JSON.stringify(tool.inputSchema)}</code>
                    </details>
                  </div>
                ))}
              </>
            ) : (
              <p>Aucune opération disponible.</p>
            )}
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => {
                setTools(undefined);
                setSelected([]);
              }}
            >
              Changer de serveur
            </button>
          </>
        )}
        {tools?.length !== 0 && (
          <>
            <label key={tools ? "approval" : "discovery"}>
              Jeton temporaire (facultatif)
              <input type="password" autoComplete="off" disabled={busy} />
              <small>
                {tools
                  ? "Si nécessaire, ressaisissez le jeton pour la vérification finale."
                  : "Effacé dès l’envoi."}
              </small>
            </label>
            <button className="button primary" disabled={busy || (!!tools && !selected.length)}>
              {busy ? "Un instant…" : tools ? "Approuver et enregistrer" : "Découvrir les opérations"}
            </button>
          </>
        )}
        <Failure error={invalid || error} />
      </form>
    </Dialog>
  );
}
