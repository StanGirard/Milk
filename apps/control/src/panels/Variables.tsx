import { useState } from "react";
import { ArrowUpRight, Braces, Code2, KeyRound, LockKeyhole, Plus, Search, Settings2 } from "lucide-react";
import { type AppConfig, type Connector } from "../../../../packages/core/src/index.js";
import { CopyLine, Dialog, Failure, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { DraftButton, type DraftProps } from "./Draft.js";
import { SecretEditor, SecretList } from "./Secrets.js";
import { Install } from "./Install.js";
import { IntegrationCard, Snippet } from "./IntegrationAccess.js";
import { ApprovalLink } from "./Release.js";
import { Mark } from "./IntegrationEditor.js";
import { localDemo } from "./local.js";
import { Confirm, useMutation } from "./shared.js";
import "./integrations.css";

type Variable = AppConfig["variables"][number];
type Editor = { slug: string; variable?: Variable; saved(message: string): void; close(): void };
function PublicVariable({ slug, variable, saved, close }: Editor) {
  const { busy, run, error } = useMutation();
  const [name, setName] = useState(variable?.name ?? "");
  return <Dialog title={variable ? "Modifier la variable" : "Ajouter une variable"} close={close} busy={busy}>
    <form autoComplete="off" className="api-variable" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const previewValue = String(form.get("preview") ?? "");
      void run(async () => {
        await call("setVariable", { slug, name }, {
          value: String(form.get("value")), ...(previewValue && { previewValue }), revision: variable?.details?.revision,
        });
        saved(name + " enregistrée. Elle sera disponible dès la prochaine lecture.");
      });
    }}>
      <small className="api-warning">Toute personne qui ouvre l’app peut lire cette valeur. Pour une clé ou un jeton, utilisez « Ajouter un secret ».</small>
      <label>Nom
        <input data-autofocus={!variable || undefined} readOnly={!!variable} required value={name} onChange={event => setName(event.target.value.toUpperCase())}
          pattern="[A-Z][A-Z0-9_]*" maxLength={63} placeholder="SITE_TITLE" title="Majuscules, chiffres et tirets bas" spellCheck={false} />
      </label>
      <label>Valeur en production
        <textarea required data-autofocus={!!variable || undefined} rows={2} name="value" defaultValue={variable?.details?.value}
          placeholder="Tableau des ventes" maxLength={4096} />
      </label>
      <label>Valeur en aperçu (facultatif)
        <textarea rows={2} name="preview" defaultValue={variable?.details?.previewValue} placeholder="Ventes de démonstration" maxLength={4096} />
      </label>
      <small>Si ce champ reste vide, l’aperçu utilise <code>milk/fixtures.json</code> ou renvoie <code>null</code>. La valeur de production ne sera jamais reprise.</small>
      <CopyLine label="la lecture de la variable" value={'await milk.env.get(' + JSON.stringify(name || "SITE_TITLE") + ')'} />
      <Failure error={error} />
      <button className="button primary" disabled={busy}>{busy ? "Enregistrement…" : "Enregistrer la variable"}</button>
    </form>
  </Dialog>;
}

type Access = AppConfig["actions"][number];
function state(action: Access, config: AppConfig) {
  if (!action.enabled) return { text: "En pause", tag: "" };
  if (!action.authorized) return config.requested.includes(action.name)
    ? { text: "Accès demandé", tag: "pending" } : { text: "Sur demande", tag: "" };
  if (config.declared.includes(action.name)) return { text: "En service", tag: "live" };
  return config.requested.includes(action.name) ? { text: "À publier", tag: "pending" } : { text: "Autorisée", tag: "live" };
}

function Actions({ config, admin, ...draft }: DraftProps & { config: AppConfig; admin: boolean }) {
  const [filter, search] = useState("");
  const missing = config.requested.filter(name => !config.actions.some(a => a.name === name));
  const actions = config.actions.filter(action => [action.title, action.name, action.label].join(" ").toLowerCase().includes(filter.toLowerCase()));
  const priority = (a: Access) => config.requested.includes(a.name) ? a.authorized && a.enabled ? 1 : 2 : 0;
  const sorted = actions.sort((a, b) => priority(b) - priority(a));
  return <section className="sheet api-actions">
    <div className="row flow">
      <h3>Actions disponibles</h3>
      <a className="text-link" href="/connections#api">Connexions de l’équipe <ArrowUpRight /></a>
    </div>
    <p>Déclarez une action dans un brouillon. Une fois l’accès accordé, publiez la version pour l’utiliser.</p>
    {missing.map(name => <p key={name} className="api-warning">
      L’action <code>{name}</code> est demandée par cette app. Ajoutez une connexion ou vérifiez l’identifiant avec l’équipe.
    </p>)}
    {!config.actions.length && !missing.length && <small>L’équipe n’a pas encore connecté d’API. Les secrets ajoutés ici seront réservés à cette app.</small>}
    {config.actions.length > 6 && <label className="search"><Search />
      <input type="search" aria-label="Rechercher une action" value={filter} onChange={event => search(event.target.value)} placeholder="Rechercher une action…" />
    </label>}
    {!actions.length && !!filter && <small>Aucune action trouvée.</small>}
    {sorted.map(action => {
      const current = state(action, config);
      const requested = config.requested.includes(action.name);
      const approval = draft.app.review?.actions.find(a => a.name === action.name)?.approvalUrl;
      return <article className="api-line" key={action.name}>
        <div className="row flow">
          <div className="api-brand">
            <Mark kind={action.provider} />
            <div><strong>{action.title}</strong>
              <small>{action.label} · {action.source === "team" ? "Organisation" : "Cette app"} · <code>{action.name}</code></small>
            </div>
          </div>
          <div className="actions">
            <span className={"tag " + current.tag}>{current.text}</span>
            {action.enabled && !requested && <DraftButton {...draft} api={action.name} />}
            {action.enabled && requested && !action.authorized && admin && !approval &&
              <a className="button" href="/connections#api">Examiner <ArrowUpRight /></a>}
          </div>
        </div>
        {requested && !action.authorized && action.enabled && <ApprovalLink url={approval} admin={admin} />}
        {requested && !action.authorized && action.enabled && !admin && <small>Un administrateur peut examiner cette demande dans Connexions.</small>}
        <details>
          <summary><Code2 /> Code SDK et données de test</summary>
          <Snippet action={action} />
          <small>Pour simuler la réponse, complétez <code>milk/fixtures.json</code>.</small>
          <CopyLine label={"l’exemple de test de " + action.name}
            value={JSON.stringify({ $api: { [action.name]: action.method === "SLACK" ? { sent: true, simulated: true } : {} } }, null, 2)} />
        </details>
      </article>;
    })}
  </section>;
}

export function Variables({ admin, ...draft }: DraftProps & { admin: boolean }) {
  const { app } = draft;
  const { slug } = app;
  const owner = app.role === "owner";
  const { data, error, retry } = useLoad(async signal => {
    const [config, catalog] = await Promise.all([call("appConfig", { slug }, {}, signal),
      owner && !localDemo ? call("catalog", {}, {}, signal) : Promise.resolve({ connectors: [] as Connector[] })]);
    return { config, connectors: catalog.connectors };
  }, { keep: true });
  const [open, edit] = useState<"public" | "secret" | "connect" | Variable>();
  const [notice, setNotice] = useState("");
  const close = () => edit(undefined);
  const saved = (message: string) => {
    close();
    setNotice(message);
    retry();
  };
  if (!data) return <Loading error={error} retry={retry} />;
  const { connectors } = data;
  const config = app.review ? { ...data.config, requested: app.review.actions.map(a => a.name) } : data.config;
  return <div className="api-project">
    <h2>Variables et secrets</h2>
    <p>Utilisez les services de l’équipe ou ajoutez vos propres réglages pour <strong>{app.name}</strong>. Les clés et les variables de production changent dès l’enregistrement.</p>
    {notice && <p role="status">{notice}</p>}
    {owner && <div className="actions api-create">
      {!localDemo && <button className="button primary" onClick={() => edit("connect")}><Plus /> Ajouter une connexion</button>}
      {!localDemo && <button className="button" onClick={() => edit("secret")}><KeyRound /> Ajouter un secret</button>}
      <button className="button" onClick={() => edit("public")}><Plus /> Ajouter une variable</button>
    </div>}
    {!config.variables.length && !config.secrets?.length && !config.actions.length && <div className="api-duo">
      <article className="sheet api-choice">
        <span className="api-mark http"><Braces /></span>
        <h3>Variables publiques</h3>
        <p>Un titre, une couleur, un identifiant. Ces valeurs sont lisibles par les utilisateurs de l’app.</p>
      </article>
      <article className="sheet api-choice">
        <span className="api-mark stripe"><LockKeyhole /></span>
        <h3>Secrets et connexions</h3>
        <p>Les clés restent chiffrées sur le serveur. L’app appelle les actions que vous autorisez.</p>
      </article>
    </div>}
    {!owner && <small>Le propriétaire gère les valeurs et les clés. Vous pouvez ajouter des actions au brouillon.</small>}
    {localDemo && <small>En local, les API sont simulées à partir de <code>milk/fixtures.json</code>. Configurez les secrets sur votre instance.</small>}
    <Actions {...draft} admin={admin} config={config} />
    {!!config.secrets && <SecretList slug={slug} secrets={config.secrets} saved={saved} />}
    {config.variables.length > 0 && <section className="sheet api-values">
      <h3>Variables de l’app</h3>
      {config.variables.map(variable => <article key={variable.name} className="api-line">
        <div className="row flow">
          <div><strong><code>{variable.name}</code></strong>
            <small>Production · {variable.preview ? "valeur d’aperçu distincte" : "sans valeur d’aperçu"}</small></div>
          {variable.details && <div className="actions">
            <button className="button" onClick={() => edit(variable)}><Settings2 /> Modifier</button>
            <Confirm danger title={"Supprimer " + variable.name + " ?"} label="Supprimer" action={async () => {
              await call("removeVariable", { slug, name: variable.name }, { revision: variable.details!.revision! });
              saved("Variable supprimée.");
            }}><p>La prochaine lecture en production renverra <code>null</code>.</p></Confirm>
          </div>}
        </div>
        <CopyLine label={"le code pour " + variable.name} value={'await milk.env.get("' + variable.name + '")'} />
      </article>)}
    </section>}
    {!!config.integrations?.length && <section className="sheet api-private">
      <h3>Connexions de cette app</h3>
      {config.integrations.map(service => <IntegrationCard key={service.id} service={service} slug={slug} connectors={connectors} saved={saved} />)}
    </section>}
    {open === "secret" ? <SecretEditor saved={saved} close={close} slug={slug} projects={[{ slug, name: app.name }]} admin={admin} />
    : open === "connect" ? <Install saved={saved} close={close} slug={slug} projects={[{ slug, name: app.name }]} admin={admin} connectors={connectors} />
    : open && <PublicVariable slug={slug} close={close} saved={saved} variable={open === "public" ? undefined : open} />}
  </div>;
}
