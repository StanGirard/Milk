import { useState } from "react";
import { Cloud, HardDrive, KeyRound, LockKeyhole, Plus } from "lucide-react";
import { awsEndpoint, type Input, type Output, type ResourceProject, type SecretRef, type StorageSettings } from "../../../../packages/core/src/index.js";
import { Dialog, Failure, Loading } from "../ui.js";
import { EditAccess, ProjectPicker, scopeText } from "./ProjectAccess.js";
import { SecretPicker } from "./Secrets.js";
import { call, useLoad } from "./api.js";
import { localDemo } from "./local.js";
import { Confirm, useMutation } from "./shared.js";
import "./services.css";

type Setup = { projects?: ResourceProject[]; preset?: SecretRef; slug?: string; close(): void; saved(text: string): void };
type Bucket = Output<"buckets">["buckets"][number];
const value = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

export function Storage({ slug, close, saved, settings, preset, projects = [], remoteOnly = false, rotation }: Setup &
  { settings?: StorageSettings; remoteOnly?: boolean; rotation?: Bucket }) {
  const { busy, error, run } = useMutation();
  const [allowed, change] = useState<Input<"grantBucket">["allowed"]>([]);
  const [secret, choose] = useState<SecretRef | undefined>(preset);
  const [remote, setRemote] = useState(!slug || remoteOnly || settings?.provider === "s3");
  const [aws, setAws] = useState(false);
  const [generated] = useState(() => "milk-" + crypto.randomUUID());
  const [region, chooseRegion] = useState("eu-west-3");
  const [created, markCreated] = useState(false);
  const previous = settings?.provider === "s3" ? settings : undefined;
  const [choice, setChoice] = useState(preset ? "key" : previous ? previous.bucketId ?? "key" : undefined);
  const team = useLoad<Output<"buckets">>(signal =>
    slug && !localDemo ? call("buckets", {}, { app: slug }, signal) : Promise.resolve({ buckets: [] }));
  const buckets = team.data?.buckets ?? [];
  const selected = choice ? buckets.find(b => b.bucketId === choice) : buckets[0];
  const provision = remote && !rotation && !selected && aws;
  const title = rotation ? "Remplacer les clés S3" : !slug ? "Partager un bucket S3" : "Stockage des fichiers";
  return (
    <Dialog title={title} close={close} busy={busy} stage={selected}>
      <form className="service-form" autoComplete="off" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const keys = secret ? { secret } : { accessKeyId: value(form, "accessKeyId"), secretAccessKey: value(form, "secretAccessKey") };
        const privateBucket = {
          provider: "s3" as const, ...keys, ...(provision ? { endpoint: awsEndpoint(region), bucket: generated, region } : {
            endpoint: value(form, "endpoint").replace(/\/+$/, ""), bucket: value(form, "bucket"), region: value(form, "region"),
          }),
        };
        void run(async () => {
          if (provision && !created) {
            await call("provisionBucket", {}, { ...keys, ...(slug && { app: slug }), bucket: generated, region, confirm: true });
            markCreated(true);
          }
          if (slug) {
            await call("configureStorage", { slug }, !remote ? { provider: "milk" } : selected ?
              { provider: "team", bucketId: selected.bucketId } : privateBucket);
            saved(remote ? "Bucket connecté. Les nouveaux fichiers seront envoyés sur S3." : "Stockage Milk activé.");
          } else if (rotation) {
            await call("rotateBucket", { bucket: rotation.bucketId }, keys);
            saved("Clés remplacées pour toutes les applications liées.");
          } else {
            await call("addBucket", {}, { ...privateBucket, allowed });
            saved(allowed?.length === 0 ? "Bucket vérifié et enregistré sans accès." : "Bucket vérifié et disponible pour les projets autorisés.");
          }
        });
      }}>
        {slug && !localDemo && !remoteOnly && <div className="service-choice">
          <button type="button" aria-pressed={!remote} disabled={busy || created} onClick={() => setRemote(false)}>
            <HardDrive /> Milk <small>64 Mio inclus</small>
          </button>
          <button type="button" aria-pressed={remote} disabled={busy || created} onClick={() => setRemote(true)}>
            <Cloud /> Mon bucket S3 <small>Jusqu’à 1 Gio</small>
          </button>
        </div>}
        {remote ? <>
          {slug && <small>Application · /{slug}</small>}
          {team.error && <small>Buckets d’équipe indisponibles. <button type="button" className="text-link" onClick={team.retry}>Réessayer</button></small>}
          {slug && buckets.length > 0 && <label>Stockage S3
            <select value={selected?.bucketId ?? "key"} disabled={busy || created} onChange={event => setChoice(event.target.value)}>
              {buckets.map(b => <option value={b.bucketId} key={b.bucketId}>{b.bucket} · {b.region} · Équipe</option>)}
              <option value="key">Utiliser mes propres clés S3</option>
            </select>
          </label>}
          {selected ? <>
            <div className="sender-card"><Cloud /><div><strong>{selected.bucket}</strong>
              <small>{selected.endpoint} · {selected.region}</small></div></div>
            <small>Cette application aura son propre dossier. Les autres applications du bucket n’auront pas accès à ses fichiers.</small>
          </> : <>
            {!rotation && !localDemo && <div className="service-choice" role="group" aria-label="Source du bucket">
              <button type="button" aria-pressed={!aws} disabled={busy || created} onClick={() => setAws(false)}>
                Bucket existant <small>AWS ou compatible S3</small>
              </button>
              <button type="button" aria-pressed={aws} disabled={busy || created} onClick={() => setAws(true)}>
                Créer sur AWS <small>Nouveau bucket privé</small>
              </button>
            </div>}
            {provision && <>
              <div className="sender-card"><Cloud /><div><strong>{generated}</strong><small>{awsEndpoint(region)}</small></div></div>
              <label>Région AWS
                <input required value={region} onChange={event => chooseRegion(event.target.value.trim().toLowerCase())}
                  autoCapitalize="none" disabled={busy || created} spellCheck={false}
                  pattern="(af|ap|ca|eu|il|me|mx|sa|us)-[a-z]{3,10}-[1-9]" placeholder="eu-west-3" />
              </label>
              {created && <p role="status">Bucket créé sur AWS. Vous pouvez réessayer la connexion sans le recréer.</p>}
            </>}
            <small>{!provision && "Utilisez un bucket privé compatible S3 avec adressage par chemin. "}Milk écrit, lit et supprime un fichier temporaire pour vérifier vos droits.</small>
            {rotation ? <div className="sender-card"><Cloud /><div><strong>{rotation.bucket}</strong>
              <small>{rotation.endpoint} · {rotation.region}</small></div></div> : !provision && <>
              <label>Point d’accès HTTPS
                <input name="endpoint" type="url" required autoCapitalize="none" spellCheck={false} defaultValue={previous?.endpoint}
                  placeholder="https://s3.eu-west-3.amazonaws.com" />
              </label>
              <div className="bucket-input">
                <label>Bucket <input name="bucket" required autoCapitalize="none" defaultValue={previous?.bucket} placeholder="mes-images" /></label>
                <label>Région <input name="region" required autoCapitalize="none" defaultValue={previous?.region} placeholder="eu-west-3" /></label>
              </div>
            </>}
            <SecretPicker slug={slug} provider="s3" value={secret} onChange={choose}>
            <label>Access key ID <input name="accessKeyId" required spellCheck={false} autoComplete="off" autoCapitalize="none" maxLength={256} /></label>
            <label>Secret access key <input name="secretAccessKey" required type="password" autoComplete="new-password" maxLength={1024} /></label>
            </SecretPicker>
            <small className="secret-hint"><LockKeyhole /> Clés chiffrées. Les objets restent dans votre bucket après suppression de l’app.</small>
            {!slug && !rotation && <ProjectPicker projects={projects} allowed={allowed} change={change} />}
            {provision && !created && <label className="account-change api-warning" key={region}>
              <input type="checkbox" required disabled={busy} />
              <span>Je confirme la création de ce bucket dans mon compte AWS en région {region}. Des frais AWS peuvent s’appliquer.</span>
            </label>}
          </>}
        </> : <p>Les fichiers restent privés dans la base Milk, avec les droits de votre application. Aucune clé à fournir.</p>}
        <Failure error={error} />
        <button className="button primary" disabled={busy || (remote && !team.data && !team.error)}>{busy ? "Vérification…" :
          provision ? created ? "Réessayer la connexion" : "Créer le bucket et le connecter" :
          rotation ? "Remplacer les clés" : !slug ? "Vérifier et enregistrer" : !remote ? "Activer le stockage Milk" :
          selected ? "Utiliser ce bucket" : "Tester et connecter"}</button>
      </form>
    </Dialog>
  );
}

export function TeamBuckets({ admin }: { admin: boolean }) {
  const { data, error, retry } = useLoad(signal => call("buckets", {}, admin ? { manage: "1" } : {}, signal), { keep: true });
  const [dialog, open] = useState<"new" | Bucket>();
  const [notice, setNotice] = useState("");
  const saved = (text: string) => { setNotice(text); open(undefined); retry(); };
  if (!admin && data && !data.buckets.length) return null;
  return <section className="sheet team-senders" id="s3" aria-labelledby="team-buckets-heading">
    <div className="row flow">
      <div className="app-identity">
        <span className="connector-symbol"><Cloud /></span>
        <div><h2 id="team-buckets-heading">Stockage S3</h2><small>Un dossier isolé par application</small></div>
      </div>
      {admin && <button className="button" disabled={!data?.projects} onClick={() => open("new")}><Plus /> Ajouter un bucket</button>}
    </div>
    {!data && <Loading error={error} retry={retry} />}
    {notice && <p role="status">{notice}</p>}
    {data?.buckets.map(bucket => <div key={bucket.bucketId} className="team-sender row flow">
      <div><strong>{bucket.bucket}</strong><small>{bucket.endpoint} · {bucket.region}</small>
        {bucket.access && <small>{scopeText(bucket.access)}</small>}
        {admin && <small>{bucket.uses} app{bucket.uses === 1 ? "" : "s"}</small>}</div>
      {admin && <div className="actions">
        {bucket.access && data.projects && <EditAccess key={bucket.access.revision} access={bucket.access} projects={data.projects}
          title={bucket.bucket} resource={{ bucket: bucket.bucketId }} saved={saved} />}
        <button className="button" onClick={() => open(bucket)}><KeyRound /> Remplacer les clés</button>
        <Confirm title="Retirer ce bucket ?" label="Retirer" danger action={async () => {
          await call("deleteBucket", { bucket: bucket.bucketId }, {});
          saved("Accès au bucket retiré pour toutes les apps liées.");
        }}><p>Les applications liées ne pourront plus utiliser ce stockage. Les fichiers restent dans votre bucket.
          Reconnectez le même bucket pour les retrouver.</p></Confirm>
      </div>}
    </div>)}
    {dialog && <Storage projects={data?.projects} rotation={dialog === "new" ? undefined : dialog} saved={saved} close={() => open(undefined)} />}
  </section>;
}
