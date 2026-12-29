import { useState, type FormEvent } from "react";
import { ArrowRight, Braces, Cloud, CreditCard, Hash, Mail, KeyRound, LockKeyhole, Plus, Server, Trash2 } from "lucide-react";
import {
  ApiAuthSchema, IntegrationSchema, isStripePreset, mcpFields, stripePreset, type ProviderId, type ResourceProject, type Input,
  type Connector, type HttpIntegration, type Integration, type IntegrationInfo, type SecretRef,
} from "../../../../packages/core/src/index.js";
import { Dialog, Failure } from "../ui.js";
import { call } from "./api.js";
import { SecretPicker, useAccountCheck } from "./Secrets.js";
import { ProjectPicker } from "./ProjectAccess.js";
import "./services.css";
import { useMutation } from "./shared.js";
import "./integrations.css";

export type Provider = Exclude<ProviderId, "resend" | "s3">;
export type Setup = { slug?: string; preset?: SecretRef; saved(message: string): void; close(): void };
const providers = {
  stripe: { title: "Stripe", text: "Suivre le solde et les virements", Icon: CreditCard },
  slack: { title: "Slack", text: "Publier dans un canal choisi", Icon: Hash },
  resend: { title: "Resend", text: "Envoyer depuis votre domaine", Icon: Mail },
  s3: { title: "Stockage S3", text: "Conserver des images et fichiers", Icon: Cloud },
  http: { title: "API sur mesure", text: "Clé API, endpoints et outils MCP pour les tâches", Icon: Braces },
  mcp: { title: "Compte de service", text: "Opérations approuvées par l’équipe", Icon: Server },
};
export function Mark({ kind }: { kind: ProviderId }) {
  const { Icon } = providers[kind];
  return <span aria-hidden className={"api-mark " + kind}><Icon /></span>;
}

export function Providers({ pick, choices = ["http", "stripe", "slack", "resend", "s3"] }: {
  pick(kind: ProviderId): void; choices?: ProviderId[];
}) {
  return <div className="api-picks">
    {choices.map(kind => <button key={kind} type="button" onClick={() => pick(kind)}>
      <Mark kind={kind} />
      <span>{providers[kind].title}<small>{providers[kind].text}</small></span>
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
const headers = { authorization: "Authorization · clé seule", bearer: "Authorization · Bearer", token: "Authorization · Token", "x-api-key": "X-API-Key",
  "api-key": "api-key", apikey: "apikey", "x-goog-api-key": "X-Goog-Api-Key", "x-auth-token": "X-Auth-Token" };
type Route = HttpIntegration["actions"][number];
const blank = (): Route => ({ name: "", title: "", method: "GET", path: "", fields: [] });

function Usage({ current, scheduled, onChange }: { current?: Route; scheduled?: boolean; onChange?: (usage: string) => void }) {
  return <label>Utilisation autorisée
    <select name="usage" onChange={event => onChange?.(event.target.value)} defaultValue={current?.execution ?? (current ? "interactive" : scheduled ? "scheduled" : "both")}>
      <option value="both">Application et tâches planifiées</option>
      <option value="scheduled">Tâches uniquement</option>
      {!scheduled && <option value="interactive">Application uniquement</option>}
    </select>
  </label>;
}

function Flexible({ source, suggested, scheduled }: { source?: HttpIntegration; suggested: string; scheduled?: boolean }) {
  const first = source?.actions.find(a => a.dynamic);
  const [name, rename] = useState(first?.name);
  const [method, select] = useState(first ? source!.actions.length > 1 ? "BOTH" : first.method : "GET");
  const [usage, changeUsage] = useState<string | undefined>(first?.execution ?? (scheduled ? "scheduled" : undefined));
  const key = name ?? suggested;
  const post = method === "BOTH" ? key + "_post" : key;
  return <>
    <div className="api-duo">
      <label>Identifiant SDK
        <input required name="dynamicName" maxLength={method === "BOTH" ? 58 : 63} placeholder="mon_api" pattern="[a-z][a-z0-9_]*"
          spellCheck={false} autoCapitalize="none" value={key} onChange={event => rename(event.target.value)} />
      </label>
      <label>Méthodes autorisées
        <select name="verbs" value={method} onChange={event => select(event.target.value)}>
          <option value="GET">GET · Lecture</option>
          <option value="POST">POST · JSON ou GraphQL</option>
          <option value="BOTH">GET et POST</option>
        </select>
      </label>
    </div>
    <Usage current={first} scheduled={scheduled} onChange={changeUsage} />
    <small>Chaque projet autorisé pourra choisir le chemin sur ce domaine. Utilisez une clé limitée aux données utiles.</small>
    {usage === "scheduled" && <small className="api-sample">Studio → Tâches → Synchroniser une API → {key}</small>}
    {usage !== "scheduled" && method !== "POST" && <code className="api-sample">{'milk.api.call("' + (key || "mon_api") + '", { path: "/v1/stats" })'}</code>}
    {method !== "GET" && <>
      {usage !== "scheduled" && <code className="api-sample">{'milk.api.call("' + (post || "mon_api") + '", { path: "/graphql", body: { query: "…" } })'}</code>}
      <small className="api-warning">POST peut modifier des données. Pour un relevé automatique, utilisez des droits de lecture seule.</small>
    </>}
  </>;
}

function McpJobFields({ source, label }: { source?: HttpIntegration; label: string }) {
  const [rows, setRows] = useState(() => (source?.actions.length ? source.actions : [blank()]).map((route, id) => ({ id, route })));
  const [next, setNext] = useState(rows.length);
  return <>
    <small>Milk ouvre une session par exécution, puis appelle l’outil choisi en POST. La tâche fournit ses arguments et reçoit la réponse JSON-RPC.</small>
    <small className="api-warning">Réservé aux tâches. Choisissez un outil de lecture et une clé limitée aux données utiles.</small>
    {rows.map(({ id, route }, index) => <fieldset className="api-route" key={id}>
      <legend>Outil MCP {index + 1}</legend>
      <div className="api-duo">
        <label>Chemin du serveur
          <input required name="path" maxLength={512} placeholder="/mcp" autoCapitalize="none" spellCheck={false}
            defaultValue={route.dynamic ? "/mcp" : route.path || "/mcp"} />
        </label>
        <label>Nom de l’outil
          <input required name="mcpTool" maxLength={128} placeholder="get_metrics" autoCapitalize="none" spellCheck={false}
            defaultValue={route.mcpTool} />
        </label>
      </div>
      <label>Identifiant de l’action dans Milk
        <input required name="action" maxLength={63} placeholder="mes_statistiques" pattern="[a-z][a-z0-9_]*"
          spellCheck={false} autoCapitalize="none" defaultValue={route.name || (index === 0 ? alias(label) : "")} />
      </label>
      <input type="hidden" name="title" value={route.title || route.name} />
      {rows.length > 1 && <button className="text-link" type="button" onClick={() => setRows(rows.filter(r => r.id !== id))}>
        Retirer cet outil
      </button>}
    </fieldset>)}
    {rows.length < 8 && <button type="button" className="button" onClick={() => {
      setRows([...rows, { id: next, route: blank() }]);
      setNext(next + 1);
    }}><Plus /> Ajouter un outil</button>}
  </>;
}

function HttpFields({ source, label, scheduled }: { source?: HttpIntegration; label: string; scheduled?: boolean }) {
  const [flexible, setFlexible] = useState(!source || source.actions.some(a => a.dynamic));
  const [format, setFormat] = useState<string>(source?.accept ?? "json");
  const [rows, setRows] = useState(() => (source?.actions.some(a => a.dynamic) ? [blank()] : source?.actions ?? [blank()]).map((route, id) => ({ id, route })));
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
    <small>La clé reste sur le serveur. Seul ce domaine HTTPS la recevra, pour les méthodes autorisées.</small>
    <label>Format de réponse
      <select name="accept" value={format} onChange={event => setFormat(event.target.value)}>
        <option value="json">JSON</option>
        <option value="json-sse">JSON et flux d’événements (SSE)</option>
        <option value="mcp">MCP avec initialisation de session</option>
      </select>
      {format === "json-sse" && <small>Milk envoie <code>Accept: application/json, text/event-stream</code> et lit une réponse JSON, y compris dans un événement du flux.</small>}
      {source && (source.accept ?? "json") !== format && <small className="api-warning">Après cette modification, vérifiez les autorisations des projets et créez un nouveau brouillon pour chaque app concernée.</small>}
    </label>
    {format === "mcp" ? <McpJobFields source={source} label={label} /> : <>
    <div className="service-choice api-mode" role="group" aria-label="Choix des chemins">
      <button type="button" aria-pressed={flexible} onClick={() => setFlexible(true)}>
        Domaine entier<small>Le code choisit les chemins</small>
      </button>
      <button type="button" aria-pressed={!flexible} onClick={() => setFlexible(false)}>
        Limiter par endpoint<small>Choisir les chemins et les paramètres autorisés</small>
      </button>
    </div>
    {!flexible && <small>Tous les autres endpoints sont bloqués. Pour chaque chemin, choisissez la méthode et les champs que l’app pourra transmettre.</small>}
    {flexible ? <Flexible source={source} scheduled={scheduled} suggested={alias(label).slice(0, 58)} /> : <>
    {rows.map(({ id, route }, index) => <fieldset className="api-route" key={id}>
      <legend>Endpoint {index + 1}</legend>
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
            spellCheck={false} autoCapitalize="none" defaultValue={route.name || (index === 0 ? alias(label).slice(0, 63) : "")} title="Minuscules, chiffres et tirets bas" />
        </label>
        <label>Libellé
          <input name="title" maxLength={88} defaultValue={route.title} placeholder="Dernières commandes" />
        </label>
      </div>
      <label>Paramètres autorisés
        <input name="fields" autoCapitalize="none" spellCheck={false} maxLength={1600} defaultValue={route.fields.join(", ")} placeholder="page, limit" />
      </label>
      <Usage scheduled={scheduled} current={route.name ? route : undefined} />
      <small>Noms séparés par des virgules. Laissez vide pour ne transmettre aucun paramètre. POST envoie du JSON et peut modifier vos données.</small>
    </fieldset>)}
    {!rows.length && <small>Sans action, la clé est conservée pour plus tard. Aucune app ne pourra l’utiliser.</small>}
    {rows.length < 8 && <button className="button" type="button" onClick={() => {
      setRows([...rows, { id: next, route: blank() }]);
      setNext(next + 1);
    }}><Plus /> Ajouter un endpoint</button>}
    </>}
    </>}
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
  const origin = field(form, "origin").replace(/\/+$/, "");
  const auth = field(form, "auth");
  if (field(form, "accept") === "mcp") {
    return { kind, origin, auth, accept: "mcp", actions: form.getAll("action").map((name, i) => ({
      name, title: column("title", i) || name, path: column("path", i), method: "POST", fields: mcpFields,
      execution: "scheduled", mcpTool: column("mcpTool", i),
    })) };
  }
  const format = field(form, "accept") === "json-sse" ? { accept: "json-sse" } : {};
  const usage = (i: number) => column("usage", i) === "interactive" ? {} : { execution: column("usage", i) };
  if (form.has("dynamicName")) {
    const name = field(form, "dynamicName");
    const verbs = field(form, "verbs");
    const methods = verbs === "BOTH" ? ["GET", "POST"] : [verbs];
    return { kind, origin, auth, ...format, actions: methods.map((method, i) => ({
      name: i ? name + "_post" : name, title: method + " · Chemin libre", method, path: "/", fields: [], dynamic: true, ...usage(0),
    })) };
  }
  return { kind, origin, auth, ...format,
    actions: form.getAll("action").map((name, i) => ({
      name, ...usage(i), title: column("title", i) || name, path: column("path", i), method: column("method", i),
      fields: column("fields", i).split(",").map(f => f.trim()).filter(Boolean),
    })) };
}

type EditorProps = Setup & {
  suggestedName?: string;
  provider: Provider; source?: IntegrationInfo; connectors: Connector[]; eligible?: ResourceProject[]; scheduled?: boolean;
};
export function IntegrationEditor({ provider: kind, source, connectors, slug, saved, close, preset, scheduled, suggestedName, eligible = [] }: EditorProps) {
  const [secret, choose] = useState<SecretRef | undefined>(preset);
  const [grants, select] = useState<Input<"grantSender">["allowed"]>([]);
  const [label, setLabel] = useState(source?.label ?? suggestedName ?? (kind === "stripe" || kind === "slack" ? providers[kind].title : ""));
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
        "Choisissez une à huit opérations distinctes." : field(form, "accept") === "mcp" ?
        "Vérifiez le domaine HTTPS sans chemin, le chemin du serveur, le nom de l’outil et l’identifiant unique de chaque action." :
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
        await call("newIntegration", {}, { ...scope, label, definition, ...credential,
          ...(!slug && grants?.length && { projects: grants }),
        });
        saved(slug ? "Clé enregistrée pour cette app." : grants?.length ?
          "Connexion ajoutée et partagée avec les projets sélectionnés." : "Connexion ajoutée. Choisissez les applications qui pourront l’utiliser.");
      }
    });
  }
  const title = source ? "Modifier " + source.label : kind === "stripe" || kind === "slack" ?
    "Connecter " + providers[kind].title : providers[kind].title;
  return <Dialog title={title} close={close} busy={busy} stage={kind}>
    {kind === "mcp" && !available.length ?
      <p>Ce service est indisponible. Contactez un administrateur de l’organisation.</p> :
      <form className="api-editor" autoComplete="off" onChange={account.edited} onSubmit={submit}>
        <small className="api-scope">{slug ? "Application · /" + slug : "Organisation"}</small>
        <label>Nom de la connexion
          <input name="label" required data-autofocus maxLength={88} disabled={!!source} pattern=".*\S.*"
            placeholder={kind === "http" ? "Commandes" : "Annuaire"} value={label} onChange={event => setLabel(event.currentTarget.value)} />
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
        {kind === "http" && <HttpFields scheduled={scheduled} label={label} source={previous?.kind === "http" ? previous : undefined} />}
        {kind === "mcp" && <McpFields connectors={available} source={previous?.kind === "mcp" ? previous : undefined} />}
        {source?.secretId && !secret && <small>Un secret enregistré est lié à cette connexion. Laissez le champ vide pour le conserver.</small>}
        <SecretPicker provider={kind} slug={slug} value={secret} onChange={choose}>
        {kind === "slack" ? <label>Jeton du bot Slack
          <input type="password" autoComplete="new-password" name="key" required={!source} pattern="xoxb-[A-Za-z0-9\-]{8,}"
            placeholder={source ? "Conserver le jeton actuel" : "xoxb-…"} maxLength={4096} />
        </label> : <SecretField required={!source} mcp={kind === "mcp"} />}
        </SecretPicker>
        {!slug && !source && !!eligible.length && <ProjectPicker api projects={eligible} allowed={grants} change={select} />}
        {account.warning}
        {source && <small>Changer de domaine, d’en-tête ou de serveur demande une nouvelle clé.
          {!slug && " Les actions modifiées devront être autorisées à nouveau."}</small>}
        {!source && <small>{slug ? "Cette connexion est réservée à l’application. Les invités et le public sont exclus." :
          "Les membres verront le nom des actions. Seuls les projets autorisés pourront les utiliser."}</small>}
        <Failure error={invalid || error} />
        <button className="button primary" disabled={busy}><KeyRound />{busy ? "Enregistrement…" : source ?
          "Enregistrer les modifications" : kind === "stripe" || kind === "slack" ? "Vérifier et connecter" : slug ? "Enregistrer la connexion" : "Créer la connexion"}</button>
      </form>}
  </Dialog>;
}
