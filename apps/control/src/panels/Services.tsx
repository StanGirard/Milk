import { useRef, useState } from "react";
import { ArrowUpRight, CheckCircle2, Cloud, HardDrive, Image, LockKeyhole, Mail, Send, Settings2 } from "lucide-react";
import type { EmailConfig, Output, ServiceOverview, StorageSettings } from "../../../../packages/core/src/index.js";
import { CopyLine, Dialog, Failure, Loading } from "../ui.js";
import { DraftButton, type DraftProps } from "./Draft.js";
import { call, useLoad } from "./api.js";
import { Confirm, useMutation } from "./shared.js";
import "./services.css";

type Setup = { slug: string; close(): void; saved(text: string): void };
const value = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
function Email({ slug, close, saved, settings }: Setup & { settings?: EmailConfig }) {
  const { busy, error, run } = useMutation();
  const key = useRef<HTMLInputElement>(null);
  const [discovery, setDiscovery] = useState<Output<"mailDomains">>();
  const [domain, setDomain] = useState(settings?.from.split("@")[1] ?? "");
  const [local, setLocal] = useState(settings?.from.split("@")[0] ?? "bonjour");
  const [external, setExternal] = useState(settings?.recipients === "any");
  const credential = () => ({ key: key.current?.value.trim() || undefined });
  function lookup() {
    void run(async () => {
      const result = await call("mailDomains", { slug }, credential());
      setDiscovery(result);
      if (!result.restricted && !result.domains.some(d => d.verified && d.name === domain)) {
        setDomain(result.domains.find(d => d.verified)?.name ?? "");
      }
    });
  }
  return (
    <Dialog title="Envoi avec Resend" close={close} busy={busy} stage={discovery}>
      <form className="service-form" autoComplete="off" onSubmit={event => {
        event.preventDefault();
        if (!discovery && !settings) return lookup();
        const form = new FormData(event.currentTarget);
        void run(async () => {
          await call("configureEmail", { slug }, {
            ...credential(), from: local.trim() + "@" + domain.trim(), name: value(form, "name") || undefined,
            recipients: external ? "any" : "members",
          });
          saved("Resend est connecté. Testez votre expéditeur en vous envoyant un message.");
        });
      }}>
        <label>Clé API Resend
          <input ref={key} type="password" autoComplete="new-password" spellCheck={false} required={!settings}
            placeholder={settings ? "Clé enregistrée · saisir pour remplacer" : "re_…"}
            maxLength={253} data-autofocus={!discovery || undefined} pattern="re_[a-zA-Z0-9_\-]{8,250}"
            onChange={() => setDiscovery(undefined)} disabled={busy} />
        </label>
        <div className="provider-meta">
          <a className="text-link" href="https://resend.com/api-keys" target="_blank" rel="noreferrer">Créer une clé <ArrowUpRight /></a>
          <a className="text-link" href="https://resend.com/domains" target="_blank" rel="noreferrer">Vérifier un domaine <ArrowUpRight /></a>
        </div>
        {!discovery && !settings && <small>Une clé complète permet de choisir un domaine vérifié. Avec une clé limitée à l’envoi, indiquez le domaine manuellement.</small>}
        {settings && !discovery && <button className="button" type="button" disabled={busy} onClick={lookup}>Charger mes domaines</button>}
        {(discovery || settings) && <>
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
          {external && <small className="danger">Chaque membre de l’app pourra envoyer des messages à toute adresse depuis votre domaine.</small>}
        </>}
        <Failure error={error} />
        <small className="secret-hint"><LockKeyhole /> Clé chiffrée côté serveur, inaccessible aux apps et aux agents.</small>
        <button className="button primary" disabled={busy}>{busy ? "Vérification…" : discovery || settings ? "Enregistrer et activer" : "Vérifier la clé"}</button>
      </form>
    </Dialog>
  );
}

function Storage({ slug, close, saved, settings }: Setup & { settings?: StorageSettings }) {
  const { busy, error, run } = useMutation();
  const [remote, setRemote] = useState(settings?.provider === "s3");
  const previous = settings?.provider === "s3" ? settings : undefined;
  return (
    <Dialog title="Stockage des fichiers" close={close} busy={busy}>
      <form className="service-form" autoComplete="off" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void run(async () => {
          await call("configureStorage", { slug }, !remote ? { provider: "milk" } : {
            provider: "s3", endpoint: value(form, "endpoint").replace(/\/+$/, ""), bucket: value(form, "bucket"),
            region: value(form, "region"), accessKeyId: value(form, "accessKeyId"), secretAccessKey: value(form, "secretAccessKey"),
          });
          saved(remote ? "Bucket vérifié. Les nouveaux fichiers seront envoyés sur S3." : "Stockage Milk activé.");
        });
      }}>
        <div className="service-choice">
          <button type="button" aria-pressed={!remote} onClick={() => setRemote(false)}>
            <HardDrive /> Milk <small>64 Mio inclus</small>
          </button>
          <button type="button" aria-pressed={remote} onClick={() => setRemote(true)}>
            <Cloud /> Mon bucket S3 <small>Jusqu’à 1 Gio</small>
          </button>
        </div>
        {remote ? <>
          <small>Bucket privé compatible S3 avec adressage par chemin. Milk y écrit, lit et supprime un fichier temporaire pour vérifier vos droits.</small>
          <label>Point d’accès HTTPS
            <input name="endpoint" type="url" required autoCapitalize="none" spellCheck={false} defaultValue={previous?.endpoint}
              placeholder="https://s3.eu-west-3.amazonaws.com" />
          </label>
          <div className="bucket-input">
            <label>Bucket <input name="bucket" required autoCapitalize="none" defaultValue={previous?.bucket} placeholder="mes-images" /></label>
            <label>Région <input name="region" required autoCapitalize="none" defaultValue={previous?.region} placeholder="eu-west-3" /></label>
          </div>
          <label>Access key ID <input name="accessKeyId" required spellCheck={false} autoCapitalize="none" maxLength={256} /></label>
          <label>Secret access key <input name="secretAccessKey" required type="password" autoComplete="new-password" maxLength={1024} /></label>
          <small className="secret-hint"><LockKeyhole /> Clés chiffrées. Les objets restent dans votre bucket après suppression de l’app.</small>
        </> : <p>Les fichiers restent privés dans la base Milk, avec les droits de votre application. Aucune clé à fournir.</p>}
        <Failure error={error} />
        <button className="button primary" disabled={busy}>{busy ? "Vérification…" : remote ? "Tester et connecter" : "Activer le stockage Milk"}</button>
      </form>
    </Dialog>
  );
}

function Status({ enabled, configured, available }: { enabled: boolean; configured: boolean; available: boolean }) {
  if (enabled && !available) return <span className="tag pending">À publier</span>;
  return <span className={enabled ? "tag live" : "tag"}>{enabled ? <><CheckCircle2 /> Activé</> : configured ? "En pause" : "À configurer"}</span>;
}

const size = (n: number) => n >= 1024 ** 3 ? "1 Gio" : n >= 1024 ** 2 ? (n / 1024 ** 2).toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + " Mio"
  : n >= 1024 ? Math.ceil(n / 1024) + " Kio" : n + " o";

export function Services({ app, drafted }: DraftProps) {
  const { slug } = app;
  const owner = app.role === "owner";
  const { data, error, retry } = useLoad(signal => call("services", { slug }, {}, signal), { keep: true });
  const action = useMutation();
  const [setup, setSetup] = useState<keyof ServiceOverview>();
  const [notice, setNotice] = useState("");
  if (!data) return <Loading error={error} retry={retry} />;
  const { email, storage } = data;
  function saved(text: string) {
    setSetup(undefined);
    setNotice(text);
    retry();
  }
  const common = { slug, close: () => setSetup(undefined), saved };
  function controls(service: keyof ServiceOverview, state: ServiceOverview[keyof ServiceOverview]) {
    const { enabled, configured } = state;
    if (!owner) return <small>Le propriétaire gère cette connexion.</small>;
    const label = service === "email" ? "Resend" : "le stockage";
    return <div className="actions">
      <button className={configured ? "button" : "button primary"} disabled={action.busy} onClick={() => setSetup(service)}>
        <Settings2 /> {configured ? "Modifier" : "Configurer"} {label}
      </button>
      {configured && <button className="button" disabled={action.busy} onClick={() => action.run(async () => {
        await call("toggleService", { slug }, { service, enabled: !enabled });
        saved(enabled ? "Service en pause." : "Service réactivé.");
      })}>{enabled ? "Suspendre" : "Réactiver"}</button>}
      {configured && (service === "email" || storage.settings?.provider === "s3") &&
        <Confirm label="Déconnecter" title={"Déconnecter " + label + " ?"} danger action={async () => {
          await call(service === "email" ? "forgetEmail" : "forgetStorage", { slug }, {});
          saved("Clés supprimées.");
        }}><p>Les clés seront supprimées de Milk. {service === "storage" && "Pour retrouver vos fichiers, reconnectez le même bucket."}</p></Confirm>}
    </div>;
  }
  return (
    <div className="service-page">
      <div className="row flow">
        <h2>Services de l’application</h2>
        <small>Brouillons · envois simulés et fichiers isolés</small>
      </div>
      {notice && <p role="status">{notice}</p>}
      <Failure error={action.error} />
      <div className="service-grid">
        <article className="sheet">
          <div className="row"><span className="service-icon"><Mail /></span><Status {...email} available={email.declared && !!app.version} /></div>
          <h3>E-mails avec Resend</h3>
          <p>{email.settings ? <>{email.settings.name} · {email.settings.from}<small>{email.settings.recipients === "any" ? "Tous les destinataires" : "Membres de l’app uniquement"}</small></>
            : "Envoyez des notifications ou des rapports depuis votre domaine."}</p>
          <div className="service-usage">
            <strong>{email.sent} envoi{email.sent !== 1 ? "s" : ""}</strong>
            <small>{email.failed} échec{email.failed !== 1 ? "s" : ""} · dernières 24 h</small>
          </div>
          {controls("email", email)}
          {email.enabled && owner && app.version > 0 && <button className="text-link service-test" disabled={action.busy} onClick={() => action.run(async () => {
            await call("testEmail", { slug }, {});
            saved("Resend a accepté l’envoi de test à votre adresse Milk.");
          })}><Send /> M’envoyer un test</button>}
          <details open={!email.declared}>
            <summary>{email.declared ? "Exemple d’envoi" : "À déclarer dans milk.yaml"}</summary>
            {!email.declared && <small>L’expéditeur et la déclaration sont séparés. Publiez une version qui demande l’envoi avant d’utiliser le SDK.</small>}
            {!email.declared && <DraftButton app={app} drafted={drafted} service="email" />}
            {!email.declared && <CopyLine label="la déclaration e-mail" value={"services:\n  email: true"} />}
            <CopyLine label="l’envoi" value={'const user = await milk.auth.getUser();\nawait milk.email.send({\n  to: user.email,\n  subject: "Votre rapport",\n  text: "Le rapport est prêt."\n});'} />
          </details>
        </article>
        <article className="sheet">
          <div className="row"><span className="service-icon files"><Image /></span><Status {...storage} available={!!storage.visibility && !!app.version} /></div>
          <h3>Images et fichiers</h3>
          <p>{storage.settings?.provider === "s3" ? "S3 · " + storage.settings.bucket : "Stockage privé Milk ou bucket compatible S3."}
            <small>5 Mio par fichier{storage.visibility && (storage.visibility === "team" ? " · partagé avec l’équipe" : " · personnel")}</small></p>
          <div className="service-usage">
            <strong>{storage.files} fichier{storage.files !== 1 ? "s" : ""}</strong>
            <small>{size(storage.bytes)} sur {size(storage.limit)}</small>
            <progress aria-label="Espace utilisé" value={storage.bytes} max={storage.limit} />
          </div>
          {controls("storage", storage)}
          <details open={!storage.visibility}>
            <summary>{storage.visibility ? "Exemple de galerie" : "À déclarer dans milk.yaml"}</summary>
            {!storage.visibility && <small>Définissez qui peut voir les fichiers dans un brouillon, puis publiez-le.</small>}
            {!storage.visibility && <DraftButton app={app} drafted={drafted} service="storage" />}
            {!storage.visibility && <CopyLine label="la déclaration du stockage" value={"services:\n  storage:\n    visibility: personal"} />}
            <a className="text-link" href="/registry/#media-library" target="_blank" rel="noreferrer">Essayer la photothèque ↗</a>
            <CopyLine label="l’ajout d’une image" value={"const photo = await milk.storage.upload(input.files[0]);\nimg.src = await milk.storage.image(photo.id);"} />
          </details>
        </article>
      </div>
      {setup === "email" && <Email {...common} settings={email.settings} />}
      {setup === "storage" && <Storage {...common} settings={storage.settings} />}
    </div>
  );
}
