import { useRef, useState } from "react";
import { ArrowUpRight, KeyRound, LockKeyhole, Mail, Plus, Users } from "lucide-react";
import type { EmailConfig, Output, SecretRef } from "../../../../packages/core/src/index.js";
import { Dialog, Failure, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { EditAccess, ProjectPicker, scopeText } from "./ProjectAccess.js";
import type { Input, ResourceProject } from "../../../../packages/core/src/index.js";
import { SecretPicker } from "./Secrets.js";
import { Confirm, useMutation } from "./shared.js";
import "./services.css";

type Setup = { projects?: ResourceProject[]; preset?: SecretRef; close(): void; saved(text: string): void };
type Sender = Output<"senders">["senders"][number];
const access = (sender: Sender) => sender.recipients === "any"
  ? "Toute adresse, y compris les liens invités" : "Membres de l’app uniquement · sans liens invités";

export function Email({ slug, close, saved, settings, preset, projects = [] }: Setup & { slug?: string; settings?: EmailConfig }) {
  const { busy, error, run } = useMutation();
  const [allowed, change] = useState<Input<"grantSender">["allowed"]>(null);
  const [secret, choose] = useState<SecretRef | undefined>(preset);
  const key = useRef<HTMLInputElement>(null);
  const [discovery, setDiscovery] = useState<Output<"mailDomains">>();
  const [domain, setDomain] = useState(settings?.from.split("@")[1] ?? "");
  const [local, setLocal] = useState(settings?.from.split("@")[0] ?? "bonjour");
  const [external, setExternal] = useState(!settings?.senderId && settings?.recipients === "any");
  const [choice, setChoice] = useState(preset ? "key" : settings ? settings.senderId ?? "key" : undefined);
  const team = useLoad<Output<"senders">>(signal =>
    slug ? call("senders", {}, { app: slug }, signal) : Promise.resolve({ senders: [] }));
  const senders = team.data?.senders ?? [];
  const selected = choice ? senders.find(d => d.senderId === choice) : senders[0];
  const savedKey = !!settings && !settings.senderId;
  const title = slug ? "Envoi avec Resend" : "Ajouter un expéditeur d’équipe";
  const credential = () => key.current?.value.trim() || undefined;
  const source = () => secret ? { secret } : { key: credential() };
  const shared = () => secret ? { secret } : { key: credential()! };
  function lookup() {
    void run(async () => {
      const result = slug ? await call("mailDomains", { slug }, source())
        : await call("senderDomains", {}, shared());
      setDiscovery(result);
      if (!result.restricted && !result.domains.some(d => d.verified && d.name === domain)) {
        setDomain(result.domains.find(d => d.verified)?.name ?? "");
      }
    });
  }
  const action = selected ? "Utiliser cet expéditeur" : discovery || savedKey
    ? slug ? "Enregistrer et activer" : "Enregistrer l’expéditeur" : "Vérifier la clé";
  return (
    <Dialog title={title} close={close} busy={busy} stage={discovery ?? selected ?? team.data}>
      {!team.data && !team.error ? <Loading error="" retry={team.retry} /> :
      <form className="service-form" autoComplete="off" onSubmit={event => {
        event.preventDefault();
        if (selected && slug) {
          void run(async () => {
            await call("configureEmail", { slug }, { senderId: selected.senderId });
            saved("Expéditeur de l’équipe activé pour cette app.");
          });
          return;
        }
        if (!discovery && !savedKey) return lookup();
        const form = new FormData(event.currentTarget);
        const sender = {
          from: local.trim() + "@" + domain.trim(), name: String(form.get("name") ?? "").trim() || undefined,
          recipients: external ? "any" as const : "members" as const,
        };
        void run(async () => {
          if (slug) {
            await call("configureEmail", { slug }, { ...sender, ...source() });
            saved("Resend est connecté. Testez votre expéditeur en vous envoyant un message.");
          } else {
            await call("addSender", {}, { ...sender, ...shared(), allowed });
            saved(allowed?.length === 0 ? "Expéditeur enregistré sans accès." : "Expéditeur disponible pour les projets autorisés.");
          }
        });
      }}>
        {slug && <small className="api-scope">Application · /{slug}</small>}
        {slug && team.error && <small>Expéditeurs d’équipe indisponibles. <button type="button" className="text-link" onClick={team.retry}>Réessayer</button></small>}
        {slug && !senders.length && !settings && !team.error && <small>
          Utilisez votre clé pour cette app ou ajoutez un expéditeur d’équipe dans <a href="/connections#resend" className="text-link">Connexions</a>.
        </small>}
        {slug && senders.length > 0 && <label>Expéditeur
          <select value={selected?.senderId ?? "key"} disabled={busy} data-autofocus={selected ? true : undefined}
            onChange={event => { setChoice(event.target.value); setDiscovery(undefined); }}>
            {senders.map(sender => <option key={sender.senderId} value={sender.senderId}>{sender.from} · Équipe</option>)}
            <option value="key">{savedKey ? "Clé de cette app" : "Utiliser ma propre clé Resend"}</option>
          </select>
        </label>}
        {selected ? <>
          <div className="sender-card"><Users /><div><strong>{selected.name || selected.from}</strong>
            <small>{selected.name && selected.from}</small></div></div>
          <small>{access(selected)}. L’administration gère cet expéditeur dans Connexions.</small>
          {savedKey && <small className="danger">Activer cet expéditeur remplacera la clé enregistrée dans cette app.</small>}
        </> : <>
        <SecretPicker provider="resend" slug={slug} value={secret} onChange={ref => { choose(ref); setDiscovery(undefined); }}>
        <label>Clé API Resend
          <input ref={key} type="password" autoComplete="new-password" spellCheck={false} required={!savedKey}
            placeholder={savedKey ? "Clé enregistrée · saisir pour remplacer" : "re_…"}
            maxLength={253} data-autofocus={!discovery || undefined} pattern="re_[a-zA-Z0-9_\-]{8,250}"
            onChange={() => setDiscovery(undefined)} disabled={busy} />
        </label>
        </SecretPicker>
        <div className="provider-meta">
          <a className="text-link" href="https://resend.com/api-keys" target="_blank" rel="noreferrer">Créer une clé <ArrowUpRight /></a>
          <a className="text-link" href="https://resend.com/domains" target="_blank" rel="noreferrer">Vérifier un domaine <ArrowUpRight /></a>
        </div>
        {!discovery && !savedKey && <small>Une clé complète permet de choisir un domaine vérifié. Avec une clé limitée à l’envoi, indiquez le domaine manuellement.</small>}
        {savedKey && !discovery && <button className="button" type="button" disabled={busy} onClick={lookup}>Charger mes domaines</button>}
        {(discovery || savedKey) && <>
          {discovery?.restricted && <small>Votre clé est limitée à l’envoi. Utilisez un domaine vérifié dans Resend.</small>}
          <div className="sender-input">
            <label>Adresse d’envoi
              <input aria-label="Début de l’adresse" data-autofocus value={local} onChange={e => setLocal(e.target.value)}
                maxLength={64} required autoCapitalize="none" spellCheck={false} placeholder="bonjour" />
            </label>
            <span>@</span>
            <label>Domaine
              {discovery && !discovery.restricted ?
                <select required value={domain} onChange={e => setDomain(e.target.value)}>
                  <option value="">Choisir…</option>
                  {discovery.domains.map(d => <option key={d.name} value={d.name} disabled={!d.verified}>
                    {d.name}{!d.verified && " · à vérifier"}
                  </option>)}
                </select>
                : <input value={domain} onChange={e => setDomain(e.target.value)} placeholder="exemple.fr"
                    autoCapitalize="none" spellCheck={false} required maxLength={253} />}
            </label>
          </div>
          {discovery && !discovery.restricted && !discovery.domains.some(d => d.verified) &&
            <p role="alert">Aucun domaine vérifié pour l’envoi. Vérifiez le DNS dans Resend puis <button type="button" className="text-link" onClick={lookup}>actualisez la liste</button>.</p>}
          <label>Nom affiché <input name="name" placeholder="Équipe produit" maxLength={64} defaultValue={settings?.name} /></label>
          <div className="sender-card">
            <Mail aria-hidden="true" />
            <span>{local || "…"}@{domain || "…"}</span>
          </div>
          <label>Destinataires
            <select value={external ? "any" : "members"} onChange={e => setExternal(e.target.value === "any")}>
              <option value="members">Membres ayant accès à l’app</option>
              <option value="any">Toute adresse, y compris externe</option>
            </select>
          </label>
          {external && <small className="danger">{slug ? "Chaque membre de l’app pourra envoyer des messages à toute adresse depuis votre domaine." : "Toutes les apps qui utilisent cet expéditeur pourront contacter des adresses externes et inviter des personnes par e-mail."}</small>}
        </>}
          {!slug && discovery && <ProjectPicker projects={projects} allowed={allowed} change={change} />}
          {!slug && <small>500 tentatives d’envoi par jour, toutes apps confondues.</small>}
          <small className="secret-hint"><LockKeyhole /> Clé chiffrée côté serveur, inaccessible aux apps et aux agents.</small>
        </>}
        <Failure error={error} />
        <button className="button primary" disabled={busy}>{busy ? "Vérification…" : action}</button>
      </form>}
    </Dialog>
  );
}

function Rotation({ sender, close, saved }: Setup & { sender: Sender }) {
  const { busy, error, run } = useMutation();
  const [secret, choose] = useState<SecretRef>();
  return <Dialog title="Remplacer la clé Resend" close={close} busy={busy}>
    <form className="service-form" autoComplete="off" onSubmit={event => {
      event.preventDefault();
      const key = String(new FormData(event.currentTarget).get("key")).trim();
      void run(async () => {
        await call("rotateSender", { sender: sender.senderId }, secret ? { secret } : { key });
        saved("Nouvelle clé active sur toutes les apps liées.");
      });
    }}>
      <p>Cette clé sera utilisée par toutes les apps qui envoient depuis <strong>{sender.from}</strong>.</p>
      <SecretPicker provider="resend" value={secret} onChange={choose}>
      <label>Nouvelle clé API Resend
        <input type="password" autoComplete="new-password" spellCheck={false} required name="key" placeholder="re_…"
          minLength={11} maxLength={253} data-autofocus pattern="re_[a-zA-Z0-9_\-]{8,250}" disabled={busy} />
      </label>
      </SecretPicker>
      <Failure error={error} />
      <button className="button primary" disabled={busy}>{busy ? "Vérification…" : "Remplacer la clé"}</button>
    </form>
  </Dialog>;
}

export function TeamSenders({ admin }: { admin: boolean }) {
  const { data, error, retry } = useLoad(signal => call("senders", {}, admin ? { manage: "1" } : {}, signal), { keep: true });
  const [dialog, setDialog] = useState<"new" | Sender>();
  const [notice, setNotice] = useState("");
  const setup = { close: () => setDialog(undefined), saved: (text: string) => {
    setDialog(undefined);
    setNotice(text);
    retry();
  } };
  return <section className="sheet team-senders" id="resend" aria-labelledby="team-senders-heading">
    <div className="row flow">
      <div className="app-identity">
        <span className="connector-symbol"><Mail /></span>
        <div><h2 id="team-senders-heading">Expéditeurs Resend</h2>
          <small>Adresses partagées dans l’organisation</small></div>
      </div>
      {admin && <button className="button" disabled={!data?.projects} onClick={() => setDialog("new")}><Plus /> Ajouter un expéditeur</button>}
    </div>
    {!data && <Loading error={error} retry={retry} />}
    {notice && <p role="status">{notice}</p>}
    {data && !data.senders.length && <p>{admin
      ? "Connectez une adresse une fois. Les propriétaires pourront l’utiliser dans Studio sans saisir la clé."
      : "Un administrateur peut partager une adresse ici. Vous pouvez aussi ajouter une clé à votre app dans Studio."}</p>}
    {data?.senders.map(sender => <div key={sender.senderId} className="team-sender row flow">
      <div>
        <strong>{sender.name && sender.name + " · "}{sender.from}</strong>
        <small>{access(sender)}</small>
        {sender.access && <small>{scopeText(sender.access)}</small>}
        {admin && <small>{sender.uses} app{sender.uses === 1 ? "" : "s"} · {sender.attempts} / 500 tentatives sur 24 h</small>}
      </div>
      {admin && <div className="actions">
        {sender.access && data.projects && <EditAccess key={sender.access.revision} access={sender.access} projects={data.projects}
          title={sender.from} resource={{ sender: sender.senderId }} saved={setup.saved} />}
        <button className="button" onClick={() => setDialog(sender)}><KeyRound /> Remplacer la clé</button>
        <Confirm title="Retirer cet expéditeur ?" label="Retirer" danger action={async () => {
          await call("deleteSender", { sender: sender.senderId }, {});
          setup.saved("Expéditeur retiré et apps déconnectées.");
        }}><p>Cette action retire {sender.from} de l’organisation. Les envois et les accès invités seront désactivés dans chaque app liée.</p></Confirm>
      </div>}
    </div>)}
    {dialog === "new" ? <Email {...setup} projects={data?.projects} /> : dialog && <Rotation sender={dialog} {...setup} />}
  </section>;
}
