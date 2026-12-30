import { localDemo } from "./local.js";
import { useState } from "react";
import { CheckCircle2, Image, KeyRound, Mail, Plug, Send, Settings2 } from "lucide-react";
import { Storage } from "./Buckets.js";
import type { ServiceOverview } from "../../../../packages/core/src/index.js";
import { CopyLine, Failure, Loading } from "../ui.js";
import { Email } from "./Resend.js";
import { DraftButton, type DraftProps } from "./Draft.js";
import { call, useLoad } from "./api.js";
import { Confirm, useMutation } from "./shared.js";
import "./services.css";

function Status({ enabled, configured, available, declared }: { enabled: boolean; configured: boolean; available: boolean; declared: boolean }) {
  if (enabled && !declared) return <span className="tag pending">À ajouter au brouillon</span>;
  if (enabled && !available) return <span className="tag pending">À publier</span>;
  return <span className={enabled ? "tag live" : "tag"}>{enabled ? <><CheckCircle2 /> Activé</> : configured ? "En pause" : "À configurer"}</span>;
}

type Setup = keyof ServiceOverview | "shared-storage";

// Only an owner can list resources granted to this project. The setup dialogs
// recheck the choices before allowing a link and keep the provider keys private.
function Configure({ slug, service, open, busy }: { slug: string; service: keyof ServiceOverview; open(next: Setup): void; busy: boolean }) {
  const mail = service === "email";
  const { data: count } = useLoad(async signal => mail
    ? (await call("senders", {}, { app: slug }, signal)).senders.length
    : (await call("buckets", {}, { app: slug }, signal)).buckets.length);
  return <>
    {!!count && <small className="service-shared">
      {count} {mail ? "expéditeur" : "bucket"}{count > 1 ? "s" : ""}{!mail && " S3"} de l’organisation disponible{count > 1 ? "s" : ""} sans saisir de clé.
    </small>}
    {!!count && !mail && <button className="button primary" disabled={busy} onClick={() => open("shared-storage")}>Choisir un bucket partagé</button>}
    <button className={count && !mail ? "button" : "button primary"} disabled={busy} onClick={() => open(service)}>
      <Settings2 /> {mail ? count ? "Choisir un expéditeur" : "Configurer Resend" : "Configurer le stockage"}
    </button>
  </>;
}

const size = (n: number) => n >= 1024 ** 3 ? "1 Gio" : n >= 1024 ** 2 ? (n / 1024 ** 2).toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + " Mio"
  : n >= 1024 ? Math.ceil(n / 1024) + " Kio" : n + " o";

export function Services({ app, drafted, variables }: DraftProps & { variables(): void }) {
  const { slug } = app;
  const owner = app.role === "owner";
  const { data, error, retry } = useLoad(signal => call("services", { slug }, {}, signal), { keep: true });
  const action = useMutation();
  const [setup, setSetup] = useState<Setup>();
  const [notice, setNotice] = useState("");
  if (!data) return <Loading error={error} retry={retry} />;
  const { email, storage } = data;
  const declaredEmail = app.review ? app.review.email !== "off" : email.declared;
  const declaredStorage = app.review ? app.review.storage !== "off" : !!storage.visibility;
  function saved(text: string) {
    setSetup(undefined);
    setNotice(text);
    retry();
  }
  const common = { slug, close: () => setSetup(undefined), saved };
  function controls(service: keyof ServiceOverview, state: ServiceOverview[keyof ServiceOverview]) {
    const { enabled, configured } = state;
    if (!owner) return <small>Le propriétaire gère cette connexion.</small>;
    const linked = service === "email" ? email.settings?.senderId : storage.settings?.provider === "s3" && storage.settings.bucketId;
    const label = service === "email" ? "Resend" : "le stockage";
    return <div className="actions">
      {!configured && !localDemo && !state.settings ? <Configure slug={slug} service={service} open={setSetup} busy={action.busy} /> :
      !(localDemo && configured) && <button className={configured ? "button" : "button primary"} disabled={action.busy} onClick={() => setSetup(service)}>
        <Settings2 /> {configured ? "Modifier" : "Configurer"} {label}
      </button>}
      {configured && <button className="button" disabled={action.busy} onClick={() => action.run(async () => {
        await call("toggleService", { slug }, { service, enabled: !enabled });
        saved(enabled ? "Service en pause." : "Service réactivé.");
      })}>{enabled ? "Suspendre" : "Réactiver"}</button>}
      {configured && (service === "email" || storage.settings?.provider === "s3") &&
        <Confirm label="Déconnecter" title={"Déconnecter " + label + " ?"} danger action={async () => {
          await call(service === "email" ? "forgetEmail" : "forgetStorage", { slug }, {});
          saved(linked ? (service === "email" ? "Expéditeur" : "Bucket") + " déconnecté de cette app." : "Service déconnecté.");
        }}><p>{linked ? "Seule cette app sera déconnectée. Les autres apps conserveront leur accès." :
          "Les secrets enregistrés dans Variables et secrets seront conservés. Cette opération ne révoque pas la clé chez le fournisseur."}{" "}
          {service === "email" ? "Les sessions des invités seront fermées." : "Pour retrouver vos fichiers, reconnectez le même bucket."}</p></Confirm>}
    </div>;
  }
  return (
    <div className="service-page">
      <div className="row flow">
        <h2>Services de l’application</h2>
        <small>Brouillons · envois simulés et fichiers isolés</small>
      </div>
      <p>Les réglages s’appliquent immédiatement à l’app en ligne. Suspendre Resend ferme aussi les sessions des invités.</p>
      {notice && <p role="status">{notice}</p>}
      <Failure error={action.error} />
      <div className="service-grid">
        <article className="sheet">
          <div className="row"><span className="service-icon"><Mail /></span>{localDemo && email.declared ? <span className="tag">Simulé</span> : <Status {...email} declared={declaredEmail} available={email.declared && !!app.version} />}</div>
          <h3>E-mails avec Resend</h3>
          {localDemo ? <p>Envoi simulé. Aucun e-mail ne quitte votre machine. Configurez Resend dans le Studio de votre instance après le déploiement.</p> : <>
          <p>{email.settings ? <>{email.settings.name && email.settings.name + " · "}{email.settings.from}<small>{email.settings.senderId && "Équipe · "}{email.settings.recipients === "any" ? "Tous les destinataires" : "Membres de l’app uniquement"}</small></>
            : "Envoyez des notifications ou des rapports depuis votre domaine."}</p>
          {(email.configured || email.sent > 0 || email.failed > 0) && <div className="service-usage">
            <strong>{email.sent} envoi{email.sent !== 1 ? "s" : ""}</strong>
            <small>{email.failed} échec{email.failed !== 1 ? "s" : ""} · dernières 24 h</small>
          </div>}
          {controls("email", email)}
          {email.enabled && owner && app.version > 0 && <button className="text-link service-test" disabled={action.busy} onClick={() => action.run(async () => {
            await call("testEmail", { slug }, {});
            saved("Resend a accepté l’envoi de test à votre adresse Milk.");
          })}><Send /> M’envoyer un test</button>}
          </>}
          {!declaredEmail && <div className="service-add">
            <DraftButton app={app} drafted={drafted} service="email" />
            <small>Pour envoyer des e-mails, activez un expéditeur et publiez une version qui déclare l’envoi.</small>
          </div>}
          <details>
            <summary>{declaredEmail ? "Exemple d’envoi" : "À déclarer dans milk.yaml"}</summary>
            {!declaredEmail && <CopyLine label="la déclaration e-mail" value={"services:\n  email: true"} />}
            <CopyLine label="l’envoi" value={'const user = await milk.auth.getUser();\nawait milk.email.send({\n  to: user.email,\n  subject: "Votre rapport",\n  text: "Le rapport est prêt."\n});'} />
          </details>
        </article>
        <article className="sheet">
          <div className="row"><span className="service-icon files"><Image /></span><Status {...storage} declared={declaredStorage} available={!!storage.visibility && !!app.version} /></div>
          <h3>Images et fichiers</h3>
          <p>{localDemo ? "Fichiers privés dans la base de développement. Le bucket S3 se configure sur votre instance." : storage.settings?.provider === "s3" ? (storage.settings.bucketId ? "S3 d’équipe · " : "S3 · ") + storage.settings.bucket : "Stockage privé Milk ou bucket compatible S3."}
            <small>5 Mio par fichier{storage.visibility && (storage.visibility === "team" ? " · partagé avec l’équipe" : " · personnel")}</small></p>
          {(storage.configured || storage.files > 0) && <div className="service-usage">
            <strong>{storage.files} fichier{storage.files !== 1 ? "s" : ""}</strong>
            <small>{size(storage.bytes)} sur {size(storage.limit)}</small>
            <progress aria-label="Espace utilisé" value={storage.bytes} max={storage.limit} />
          </div>}
          {controls("storage", storage)}
          {!declaredStorage && <div className="service-add">
            <DraftButton app={app} drafted={drafted} service="storage" />
            <small>Choisissez qui pourra consulter les fichiers, puis publiez le brouillon.</small>
          </div>}
          <details>
            <summary>{declaredStorage ? "Exemple de galerie" : "À déclarer dans milk.yaml"}</summary>
            {!declaredStorage && <CopyLine label="la déclaration du stockage" value={"services:\n  storage:\n    visibility: personal"} />}
            <a className="text-link" href="/registry/#media-library" target="_blank" rel="noreferrer">Essayer la photothèque ↗</a>
            <CopyLine label="l’ajout d’une image" value={"const photo = await milk.storage.upload(input.files[0]);\nimg.src = await milk.storage.image(photo.id);"} />
          </details>
        </article>
      </div>
      <div className="actions service-links">
        <a className="button" href="#api"><Plug /> Actions et connexions</a>
        <button className="button" onClick={variables}><KeyRound /> Variables et secrets</button>
      </div>
      {setup === "email" && <Email {...common} settings={email.settings} />}
      {(setup === "storage" || setup === "shared-storage") && <Storage {...common} settings={storage.settings} remoteOnly={setup === "shared-storage"} />}
    </div>
  );
}
