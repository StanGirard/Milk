import { useState, type FormEvent, type ReactNode } from "react";
import { KeyRound, LockKeyhole, RefreshCw, ShieldCheck } from "lucide-react";
import type { ApiCatalog, ProviderId, SecretInfo, SecretRef } from "../../../../packages/core/src/index.js";
import { RequestError } from "../api.js";
import { Dialog, Failure } from "../ui.js";
import { call, useLoad } from "./api.js";
import { localDemo } from "./local.js";
import { Confirm, date, useMutation } from "./shared.js";

type Saved = { slug?: string; saved(message: string): void };
type Editor = Saved & {
  projects: NonNullable<ApiCatalog["projects"]>; admin: boolean; initial?: SecretInfo; close(): void;
};
const scopeName = (slug?: string) => slug ? "Application · /" + slug : "Organisation";
function label(target: string | null) {
  if (!target) return "À associer à une connexion";
  if (target === "slack" || target === "resend") return target === "slack" ? "Slack" : "Resend";
  return target.replace(/^http:[^:]+:https:\/\//, "").replace(/^s3:https:\/\//, "S3 · ");
}

export function useAccountCheck() {
  const [changed, show] = useState(false);
  const [confirmed, set] = useState(false);
  return {
    input: confirmed ? { confirmAccountChange: true as const } : {},
    edited(event: FormEvent<HTMLFormElement>) {
      if (event.target !== event.currentTarget.elements.namedItem("confirmAccountChange")) {
        show(false);
        set(false);
      }
    },
    async verify(work: () => Promise<unknown>) {
      try { await work(); } catch (reason) {
        if (reason instanceof RequestError && reason.code === "ACCOUNT_CHANGED") show(true);
        throw reason;
      }
    },
    warning: changed && <label className="account-change api-warning">
      <input type="checkbox" name="confirmAccountChange" required checked={confirmed} onChange={event => set(event.target.checked)} />
      <span>Je confirme le changement de compte ou de mode. Les accès partagés devront être autorisés de nouveau.</span>
    </label>,
  };
}

export function SecretEditor({ slug, projects, admin, initial, close, saved }: Editor) {
  const [target, set] = useState(slug ?? (admin ? "" : projects[0]?.slug ?? ""));
  const [name, rename] = useState(initial?.name ?? "");
  const [kind, choose] = useState(initial?.kind ?? "text");
  const { busy, run, error } = useMutation();
  const account = useAccountCheck();
  return <Dialog title={initial ? "Remplacer " + name : "Ajouter un secret"} close={close} busy={busy}>
    <form autoComplete="off" className="api-editor secret-editor" onChange={account.edited} onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget;
      const fields = new FormData(form);
      const raw = (key: string) => String(fields.get(key) ?? "");
      const value = kind === "s3" ? { accessKeyId: raw("accessKeyId").trim(), secretAccessKey: raw("value") } : raw("value");
      const scope = target ? { app: target } : {};
      void run(async () => {
        if (initial) {
          await account.verify(() => call("rotateSecret", { secret: initial.id },
            { ...scope, value, revision: initial.revision, ...account.input }));
          saved(name + " remplacé. Les connexions liées utilisent la nouvelle valeur.");
        } else {
          await call("createSecret", {}, { ...scope, name, value });
          saved(name + " enregistré · " + scopeName(target) + ". Sélectionnez ce secret en ajoutant une connexion.");
        }
      });
    }}>
      {initial ? <>
        <small className="api-scope">{scopeName(target)}</small>
        <div className="secret-use"><LockKeyhole /><div><strong>{label(initial.destination)}</strong>
          <small>{initial.uses.length ? "Mise à jour immédiate de " + initial.uses.join(", ") : "Aucune connexion liée"}</small></div></div>
        {!!initial.uses.length && <small>Milk vérifie les accès connus de Slack, Stripe, Resend et S3 avant de remplacer la clé.
          Pour une API personnalisée ou MCP, vérifiez les droits auprès du fournisseur.</small>}
      </> : <>
        <label>Disponible pour
          <select value={target} onChange={e => set(e.target.value)}>
            {admin && <option value="">Organisation</option>}
            {projects.map(p => <option key={p.slug} value={p.slug}>App · {p.name} (/{p.slug})</option>)}
          </select>
        </label>
        <small>{target ? "Seul le propriétaire de cette app pourra l’associer à une connexion privée." :
          "Les administrateurs pourront l’associer à un service d’équipe. Les apps utilisent uniquement les actions autorisées."}</small>
        <label>Nom du secret
          <input required data-autofocus value={name} onChange={event => rename(event.target.value.toUpperCase())}
            pattern="[A-Z][A-Z0-9_]*" placeholder="CRM_API_KEY" maxLength={63} autoCapitalize="characters" spellCheck={false}
            title="Commencez par une lettre. Utilisez des majuscules, chiffres et tirets bas." />
        </label>
        <label>Type
          <select value={kind} onChange={e => choose(e.target.value === "s3" ? "s3" : "text")}>
            <option value="text">Clé API ou jeton</option><option value="s3">Paire de clés S3</option>
          </select>
        </label>
      </>}
      {kind === "s3" && <label>Access key ID
        <input required minLength={3} maxLength={256} spellCheck={false} autoCapitalize="none" name="accessKeyId" />
      </label>}
      <label>{kind === "s3" ? "Secret access key" : initial ? "Nouvelle valeur" : "Valeur du secret"}
        <input key={kind + target} required type="password" autoComplete="new-password" name="value"
          placeholder="Collez la valeur ici" minLength={kind === "s3" ? 8 : 1} maxLength={kind === "s3" ? 1024 : 4096}
          autoCapitalize="none" spellCheck={false} />
      </label>
      <small className="api-secret"><ShieldCheck />Chiffrée côté serveur. Après enregistrement, vous pourrez remplacer la valeur, sans la relire.</small>
      {account.warning}
      <Failure error={error} />
      <button className="button primary" disabled={busy}><KeyRound /> {busy ? "Enregistrement…" : initial ? "Remplacer le secret" : "Enregistrer le secret"}</button>
    </form>
  </Dialog>;
}

export function SecretList({ secrets, slug, saved }: Saved & { secrets: SecretInfo[] }) {
  const [current, select] = useState<SecretInfo>();
  if (!secrets.length) return null;
  return <section className="sheet api-values secret-list" id={slug ? "app-secrets" : "secrets"}>
    <div className="row flow"><h3>{slug ? "Secrets de l’app" : "Secrets de l’organisation"}</h3>
      <small className="trust"><LockKeyhole /> Valeurs chiffrées</small></div>
    {secrets.map(secret => <article className="api-line" key={secret.id}>
      <div className="row flow">
        <div><strong><code>{secret.name}</code></strong>
          <small>{label(secret.destination)} · {date(secret.updatedAt)}</small>
          {secret.uses.length > 0 && <small>Utilisé par {secret.uses.join(", ")}</small>}
        </div>
        <div className="actions">
          <button className="button" onClick={() => select(secret)}><RefreshCw /> Remplacer</button>
          {!secret.uses.length && <Confirm label="Supprimer" danger title={"Supprimer " + secret.name + " ?"} action={async () => {
            await call("removeSecret", { secret: secret.id }, { ...(slug && { app: slug }), revision: secret.revision });
            saved("Secret retiré de Milk.");
          }}><p>Cette valeur sera effacée de Milk. Pour invalider la clé, révoquez-la aussi chez son fournisseur.</p></Confirm>}
        </div>
      </div>
    </article>)}
    {secrets.some(s => s.uses.length > 0) && <small>Détachez les connexions liées pour pouvoir supprimer un secret.</small>}
    {current && <SecretEditor initial={current} slug={slug} admin={!slug} projects={[]} close={() => select(undefined)}
      saved={text => { select(undefined); saved(text); }} />}
  </section>;
}

type Picker = { slug?: string; provider: ProviderId; value?: SecretRef; onChange(ref?: SecretRef): void; children: ReactNode };
function compatible(info: SecretInfo, provider: ProviderId) {
  if ((provider === "s3") !== (info.kind === "s3")) return false;
  const target = info.destination;
  if (!target) return true;
  if (provider === "stripe") return target === "http:bearer:https://api.stripe.com";
  if (provider === "mcp") return target.startsWith("MCP · ");
  if (provider === "s3" || provider === "http") return target.startsWith(provider + ":");
  return target === provider;
}

export function SecretPicker({ slug, provider, onChange, value, children }: Picker) {
  const { data = [], error, retry } = useLoad(async signal => {
    if (localDemo) return [];
    const list = slug ? (await call("appConfig", { slug }, {}, signal)).secrets :
      (await call("integrations", {}, {}, signal)).management?.secrets;
    return list?.filter(item => compatible(item, provider)) ?? [];
  });
  const selected = data.find(item => item.id === value?.id);
  return <>
    {error && <small>Secrets indisponibles. <button className="text-link" type="button" onClick={retry}>Réessayer</button></small>}
    {data.length > 0 && <label>Utiliser un secret enregistré
      <select value={value?.id ?? ""} onChange={event => {
        const choice = data.find(item => item.id === event.target.value);
        onChange(choice && { id: choice.id, revision: choice.revision });
      }}>
        <option value="">Saisir une clé directement</option>
        {data.map(item => <option key={item.id} value={item.id}>{item.name} · {slug ? "Cette app" : "Organisation"}</option>)}
      </select>
    </label>}
    {value ? <small className="api-secret"><LockKeyhole />{selected?.destination ? "Réservé à " + label(selected.destination) :
      "La première vérification réservera ce secret à cette destination."} La rotation se fait dans Secrets.</small> : children}
  </>;
}
