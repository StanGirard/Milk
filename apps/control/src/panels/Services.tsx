import { localDemo } from "./local.js";
import { useState } from "react";
import { CheckCircle2, Cloud, HardDrive, Image, LockKeyhole, Mail, Send, Settings2 } from "lucide-react";
import type { ServiceOverview, StorageSettings } from "../../../../packages/core/src/index.js";
import { CopyLine, Dialog, Failure, Loading } from "../ui.js";
import { Email } from "./Resend.js";
import { DraftButton, type DraftProps } from "./Draft.js";
import { call, useLoad } from "./api.js";
import { Confirm, useMutation } from "./shared.js";
import "./services.css";

type Setup = { slug: string; close(): void; saved(text: string): void };
const value = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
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
        {!localDemo && <div className="service-choice">
          <button type="button" aria-pressed={!remote} onClick={() => setRemote(false)}>
            <HardDrive /> Milk <small>64 Mio inclus</small>
          </button>
          <button type="button" aria-pressed={remote} onClick={() => setRemote(true)}>
            <Cloud /> Mon bucket S3 <small>Jusqu’à 1 Gio</small>
          </button>
        </div>}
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
    const linked = service === "email" && email.settings?.senderId;
    const label = service === "email" ? "Resend" : "le stockage";
    return <div className="actions">
      {!(localDemo && configured) && <button className={configured ? "button" : "button primary"} disabled={action.busy} onClick={() => setSetup(service)}>
        <Settings2 /> {configured ? "Modifier" : "Configurer"} {label}
      </button>}
      {configured && <button className="button" disabled={action.busy} onClick={() => action.run(async () => {
        await call("toggleService", { slug }, { service, enabled: !enabled });
        saved(enabled ? "Service en pause." : "Service réactivé.");
      })}>{enabled ? "Suspendre" : "Réactiver"}</button>}
      {configured && (service === "email" || storage.settings?.provider === "s3") &&
        <Confirm label="Déconnecter" title={"Déconnecter " + label + " ?"} danger action={async () => {
          await call(service === "email" ? "forgetEmail" : "forgetStorage", { slug }, {});
          saved(linked ? "Expéditeur déconnecté de cette app." : "Clés supprimées.");
        }}><p>{linked ? "L’expéditeur restera disponible pour les autres apps." : "Les clés seront supprimées de Milk."} {service === "storage" && "Pour retrouver vos fichiers, reconnectez le même bucket."}</p></Confirm>}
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
          <div className="row"><span className="service-icon"><Mail /></span>{localDemo && email.declared ? <span className="tag">Simulé</span> : <Status {...email} available={email.declared && !!app.version} />}</div>
          <h3>E-mails avec Resend</h3>
          {localDemo ? <p>Envoi simulé. Aucun e-mail ne quitte votre machine. Configurez Resend dans le Studio de votre instance après le déploiement.</p> : <>
          <p>{email.settings ? <>{email.settings.name && email.settings.name + " · "}{email.settings.from}<small>{email.settings.senderId && "Équipe · "}{email.settings.recipients === "any" ? "Tous les destinataires" : "Membres de l’app uniquement"}</small></>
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
          </>}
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
          <p>{localDemo ? "Fichiers privés dans la base de développement. Le bucket S3 se configure sur votre instance." : storage.settings?.provider === "s3" ? "S3 · " + storage.settings.bucket : "Stockage privé Milk ou bucket compatible S3."}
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
