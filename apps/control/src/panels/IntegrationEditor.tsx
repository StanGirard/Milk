import { useState, type FormEvent } from "react";
import { ArrowRight, Braces, Cloud, CreditCard, Hash, Mail, KeyRound, LockKeyhole, Plus, Server, Trash2 } from "lucide-react";
import {
  ApiAuthSchema, IntegrationSchema, isStripePreset, providers as directory, stripePreset, type ProviderId,
  type Connector, type HttpIntegration, type Integration, type IntegrationInfo, type SecretRef,
} from "../../../../packages/core/src/index.js";
import { Dialog, Failure } from "../ui.js";
import { call } from "./api.js";
import { SecretPicker, useAccountCheck } from "./Secrets.js";
import { useMutation } from "./shared.js";
import "./integrations.css";

export type Provider = Exclude<ProviderId, "resend" | "s3">;
export type Setup = { slug?: string; saved(message: string): void; close(): void };
const providers = {
  stripe: { title: "Stripe", text: "Suivre le solde et les virements", Icon: CreditCard },
  slack: { title: "Slack", text: "Publier dans un canal choisi", Icon: Hash },
  resend: { title: "Resend", text: "Envoyer depuis votre domaine", Icon: Mail },
  s3: { title: "Stockage S3", text: "Conserver des images et fichiers", Icon: Cloud },
  http: { title: "API sur mesure", text: "Votre clé et vos routes HTTPS", Icon: Braces },
  mcp: { title: "Serveur MCP", text: "Opérations approuvées par l’équipe", Icon: Server },
};
export function Mark({ kind }: { kind: ProviderId }) {
  const { Icon } = providers[kind];
  return <span aria-hidden className={"api-mark " + kind}><Icon /></span>;
}

export function Providers({ pick, mcp }: { pick(kind: ProviderId): void; mcp: boolean }) {
  return <div className="api-picks">
    {(Object.keys(directory) as ProviderId[]).map(kind => <button key={kind} type="button" onClick={() => pick(kind)}>
      <Mark kind={kind} />
      <span>{providers[kind].title}<small>{kind === "mcp" && !mcp ? "Importer un serveur de confiance" : providers[kind].text}</small></span>
      <ArrowRight />
    </button>)}
  </div>;
}

export function SecretField({ required = true, mcp = false }) {
  return <label>{mcp ? "Jeton du service" : required ? "Clé secrète" : "Nouvelle clé (facultatif)"}
    <input required={required} minLength={8} maxLength={4096} type="password" autoComplete="new-password"
      spellCheck={false} autoCapitalize="none" name="key" placeholder={required ? "Collez la clé ici" : "Conserver la clé actuelle"} />
    <small className="api-secret"><LockKeyhole /> Chiffrée sur le serveur, jamais lisible par l’app ou l’agent.</small>
  </label>;
}

const field = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const headers = { bearer: "Authorization · Bearer", token: "Authorization · Token", "x-api-key": "X-API-Key",
  "api-key": "api-key", apikey: "apikey", "x-goog-api-key": "X-Goog-Api-Key", "x-auth-token": "X-Auth-Token" };
type Route = HttpIntegration["actions"][number];
const blank = (): Route => ({ name: "", title: "", method: "GET", path: "", fields: [] });

function HttpFields({ source }: { source?: HttpIntegration }) {
  const [rows, setRows] = useState(() => (source?.actions ?? [blank()]).map((route, id) => ({ id, route })));
  const [next, setNext] = useState(rows.length);
  return <>
    <div className="api-endpoint">
      <label>Adresse de l’API
        <input required type="url" name="origin" placeholder="https://api.exemple.fr" defaultValue={source?.origin}
          autoCapitalize="none" spellCheck={false} maxLength={400} />
      </label>
      <label>En-tête de la clé
        <select name="auth" defaultValue={source?.auth ?? "bearer"}>
          {ApiAuthSchema.options.map(name => <option value={name} key={name}>{headers[name]}</option>)}
        </select>
      </label>
    </div>
    <small>Milk enverra la clé uniquement à cette adresse. Vérifiez le domaine avant d’enregistrer.</small>
    {rows.map(({ id, route }, index) => <fieldset className="api-route" key={id}>
      <legend>Action {index + 1}</legend>
      <div className="api-verb">
        <select aria-label={"Méthode " + (index + 1)} name="method" defaultValue={route.method}>
          <option value="GET">GET</option><option value="POST">POST</option>
        </select>
        <input aria-label={"Chemin " + (index + 1)} required name="path" maxLength={512} placeholder="/v1/commandes"
          autoCapitalize="none" spellCheck={false} defaultValue={route.path} />
        <button type="button" className="icon-button danger" aria-label={"Retirer l’action " + (index + 1)}
          onClick={() => setRows(rows.filter(r => r.id !== id))}><Trash2 /></button>
      </div>
      <div className="api-duo">
        <label>Identifiant SDK
          <input required name="action" maxLength={63} placeholder="commandes" pattern="[a-z][a-z0-9_]*"
            spellCheck={false} autoCapitalize="none" defaultValue={route.name} title="Minuscules, chiffres et tirets bas" />
        </label>
        <label>Libellé
          <input name="title" maxLength={88} defaultValue={route.title} placeholder="Dernières commandes" />
        </label>
      </div>
      <label>Paramètres autorisés
        <input name="fields" autoCapitalize="none" spellCheck={false} maxLength={1600} defaultValue={route.fields.join(", ")} placeholder="page, limit" />
      </label>
      <small>Noms séparés par des virgules. Laissez vide pour ne transmettre aucun paramètre. POST envoie du JSON et peut modifier vos données.</small>
    </fieldset>)}
    {!rows.length && <small>Sans action, la clé est conservée pour plus tard. Aucune app ne pourra l’utiliser.</small>}
    {rows.length < 8 && <button className="button" type="button" onClick={() => {
      setRows([...rows, { id: next, route: blank() }]);
      setNext(next + 1);
    }}><Plus /> Ajouter une action</button>}
  </>;
}

function SlackFields({ source }: { source?: Extract<Integration, { kind: "slack" }> }) {
  const [rows, setRows] = useState(() => (source?.actions ?? [{ name: "slack_alerte", title: "Envoyer une alerte", channel: "" }])
    .map((action, id) => ({ id, action })));
  const [next, setNext] = useState(rows.length);
  return <>
    <small>Créez un <a className="text-link" href="https://api.slack.com/apps" target="_blank" rel="noreferrer">bot Slack ↗</a> avec le droit <code>chat:write</code>. Installez-le dans votre espace et invitez-le dans chaque canal choisi.</small>
    {rows.map(({ id, action }, index) => <fieldset className="api-route" key={id}>
      <legend>Canal {index + 1}</legend>
      <label>Identifiant du canal
        <input required name="channel" pattern="[CG][A-Z0-9]{7,31}" placeholder="C0123456789" defaultValue={action.channel}
          autoCapitalize="characters" spellCheck={false} title="L’identifiant du canal commence par C ou G" />
      </label>
      <small>Copiez l’identifiant en bas des informations du canal dans Slack. L’app ne choisit que le texte.</small>
      <div className="api-duo">
        <label>Identifiant SDK
          <input required name="action" maxLength={63} pattern="[a-z][a-z0-9_]*" placeholder="slack_alerte"
            autoCapitalize="none" spellCheck={false} defaultValue={action.name} />
        </label>
        <label>Libellé
          <input required name="title" maxLength={88} defaultValue={action.title} placeholder="Alerter les ventes" />
        </label>
      </div>
      {rows.length > 1 && <button type="button" className="text-link" onClick={() => setRows(rows.filter(r => r.id !== id))}>Retirer ce canal</button>}
    </fieldset>)}
    {rows.length < 8 && <button className="button" type="button" onClick={() => {
      setRows([...rows, { id: next, action: { name: "", title: "", channel: "" } }]);
      setNext(next + 1);
    }}><Plus /> Ajouter un canal</button>}
    <small>Milk vérifie le jeton du bot sans envoyer de message. Le premier envoi confirmera son accès au canal.</small>
  </>;
}

function McpFields({ connectors, source }: { connectors: Connector[]; source?: Extract<Integration, { kind: "mcp" }> }) {
  const [server, setServer] = useState(source?.connector ?? connectors[0]?.id);
  const selected = connectors.find(c => c.id === server);
  return <>
    <label>Serveur approuvé
      <select value={server} name="connector" onChange={event => setServer(event.target.value)}>
        {connectors.map(c => <option key={c.id} value={c.id}>{c.name} · {c.id}</option>)}
      </select>
    </label>
    <small>Utilisez un compte de service. Vos connexions personnelles restent séparées.</small>
    <div className="api-checks" key={server}>
      {selected?.tools.map(tool => {
        const previous = source?.connector === server ? source.actions.find(a => a.tool === tool) : undefined;
        return <label key={tool}>
          <input type="checkbox" name="tool" value={tool} defaultChecked={!!previous} />
          <span>{previous?.title ?? tool}<small>{previous?.name ?? alias(tool)}</small></span>
        </label>;
      })}
    </div>
  </>;
}

const alias = (tool: string) => tool.toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^([^a-z])/, "outil_$1").slice(0, 63);

function parseDefinition(kind: Provider, form: FormData, source?: Integration) {
  if (kind === "slack") {
    return { kind, actions: form.getAll("channel").map((channel, i) => ({
      channel, method: "SLACK", name: form.getAll("action")[i], title: form.getAll("title")[i],
    })) };
  }
  if (kind === "stripe") {
    const prefix = field(form, "prefix");
    return { ...stripePreset, actions: stripePreset.actions.filter(a => form.has(a.name)).map(a =>
      ({ ...a, name: prefix + a.name.slice(6) })) };
  }
  if (kind === "mcp") {
    const connector = field(form, "connector");
    return { kind, connector, actions: form.getAll("tool").map(String).map(tool =>
      (source?.kind === "mcp" && source.connector === connector && source.actions.find(a => a.tool === tool)) ||
      { name: alias(tool), title: tool.slice(0, 88), method: "MCP", tool }) };
  }
  const column = (key: string, index: number) => String(form.getAll(key)[index] ?? "").trim();
  return { kind, origin: field(form, "origin").replace(/\/+$/, ""), auth: field(form, "auth"),
    actions: form.getAll("action").map((name, i) => ({
      name, title: column("title", i) || name, path: column("path", i), method: column("method", i),
      fields: column("fields", i).split(",").map(f => f.trim()).filter(Boolean),
    })) };
}

type EditorProps = Setup & {
  provider: Provider; source?: IntegrationInfo; connectors: Connector[];
};
export function IntegrationEditor({ provider: kind, source, connectors, slug, saved, close }: EditorProps) {
  const [secret, choose] = useState<SecretRef>();
  const account = useAccountCheck();
  const [invalid, setInvalid] = useState("");
  const { busy, run, error } = useMutation();
  const previous = source?.definition;
  const available = connectors.filter(c => c.available !== false);
  const [prefix, setPrefix] = useState(() => previous?.kind === "http" && isStripePreset(previous)
    ? previous.actions[0].name.replace(/_(solde|virements)$/, "") : "stripe");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!kind || busy) return;
    const form = new FormData(event.currentTarget);
    const parsed = IntegrationSchema.safeParse(parseDefinition(kind, form, previous));
    if (!parsed.success || (kind === "stripe" && !parsed.data.actions.length)) {
      setInvalid(kind === "slack" ? "Vérifiez les canaux et choisissez un identifiant unique par canal." : kind === "stripe" ? "Choisissez au moins une lecture Stripe." : kind === "mcp" ?
        "Choisissez une à huit opérations distinctes." :
        "Vérifiez l’adresse HTTPS sans chemin, les routes sans paramètres et les identifiants uniques.");
      return;
    }
    const label = field(form, "label");
    const definition = parsed.data;
    // Keep an attempted replacement in the password input until the dialog
    // closes. An empty field on retry means "keep the previous credential".
    const key = secret ? "" : field(form, "key");
    if (!secret && form.get("key") && !key) {
      setInvalid("La clé ne peut pas contenir uniquement des espaces.");
      return;
    }
    const credential = secret ? { secret } : key ? { key } : {};
    const scope = slug ? { app: slug } : {};
    setInvalid("");
    void run(async () => {
      if (source) {
        await account.verify(() => call("changeIntegration", { integration: source.id },
          { ...scope, revision: source.revision, definition, ...credential, ...account.input }));
        saved(slug ? "Connexion mise à jour." : "Connexion mise à jour. Vérifiez les accès aux actions modifiées.");
      } else {
        await call("newIntegration", {}, { ...scope, label, definition, ...credential });
        saved(slug ? "Clé enregistrée pour cette app." : "Connexion ajoutée. Choisissez les applications qui pourront l’utiliser.");
      }
    });
  }
  const title = source ? "Modifier " + source.label : kind === "stripe" || kind === "slack" ?
    "Connecter " + providers[kind].title : providers[kind].title;
  return <Dialog title={title} close={close} busy={busy} stage={kind}>
    {kind === "mcp" && !available.length ?
      <p>Un administrateur doit d’abord importer un serveur dans <a href="/connections#comptes" className="text-link">Connexions</a>.</p> :
      <form className="api-editor" autoComplete="off" onChange={account.edited} onSubmit={submit}>
        <small className="api-scope">{slug ? "Application · /" + slug : "Organisation"}</small>
        <label>Nom de la connexion
          <input name="label" required data-autofocus maxLength={88} disabled={!!source} pattern=".*\S.*"
            placeholder={kind === "http" ? "Commandes" : "Annuaire"} defaultValue={source?.label ?? (kind === "stripe" || kind === "slack" ? providers[kind].title : "")} />
        </label>
        {kind === "stripe" && <>
          <div className="api-checks">
            {stripePreset.actions.map((a, i) => <label key={a.name}>
              <input type="checkbox" name={a.name} defaultChecked={previous?.kind === "http"
                ? previous.actions.some(p => p.path === a.path) : !i} />
              <span>{a.title}<small>{prefix + a.name.slice(6)}</small></span>
            </label>)}
          </div>
          <details>
            <summary>Personnaliser les identifiants</summary>
            <label>Préfixe SDK
              <input required name="prefix" maxLength={52} pattern="[a-z][a-z0-9_]*" spellCheck={false}
                autoCapitalize="none" value={prefix} onChange={event => setPrefix(event.target.value)} />
            </label>
          </details>
          <small>Utilisez une <a className="text-link" href="https://dashboard.stripe.com/apikeys" target="_blank" rel="noreferrer">clé restreinte Stripe ↗</a> avec les droits de lecture choisis. Milk vérifie chaque lecture avec la nouvelle clé, sans conserver les résultats.</small>
        </>}
        {kind === "slack" && <SlackFields source={previous?.kind === "slack" ? previous : undefined} />}
        {kind === "http" && <HttpFields source={previous?.kind === "http" ? previous : undefined} />}
        {kind === "mcp" && <McpFields connectors={available} source={previous?.kind === "mcp" ? previous : undefined} />}
        {source?.secretId && !secret && <small>Un secret enregistré est lié à cette connexion. Laissez le champ vide pour le conserver.</small>}
        <SecretPicker provider={kind} slug={slug} value={secret} onChange={choose}>
        {kind === "slack" ? <label>Jeton du bot Slack
          <input type="password" autoComplete="new-password" name="key" required={!source} pattern="xoxb-[A-Za-z0-9\-]{8,}"
            placeholder={source ? "Conserver le jeton actuel" : "xoxb-…"} maxLength={4096} />
        </label> : <SecretField required={!source} mcp={kind === "mcp"} />}
        </SecretPicker>
        {account.warning}
        {source && <small>Changer de domaine, d’en-tête ou de serveur demande une nouvelle clé.
          {!slug && " Les actions modifiées devront être autorisées à nouveau."}</small>}
        {!source && <small>{slug ? "Seuls les membres qui ouvrent cette app pourront appeler les actions publiées. Les invités sont exclus." :
          "Les membres verront les actions dans le catalogue. Aucune application n’aura accès sans votre accord."}</small>}
        <Failure error={invalid || error} />
        <button className="button primary" disabled={busy}><KeyRound />{busy ? "Enregistrement…" : source ?
          "Enregistrer les modifications" : kind === "stripe" || kind === "slack" ? "Vérifier et connecter" : slug ? "Enregistrer la connexion" : "Créer la connexion"}</button>
      </form>}
  </Dialog>;
}
