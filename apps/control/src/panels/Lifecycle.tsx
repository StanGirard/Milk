import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import type { InventoryItem } from "../../../../packages/core/src/index.js";
import { leave } from "../api.js";
import { Dialog, Failure, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { useMutation } from "./shared.js";
import "./lifecycle.css";

type Target = Pick<InventoryItem, "slug" | "name" | "ownerName">;
type Props = {
  app: Target;
  // The signed-in owner. Absent when an administrator stands in for an inactive one.
  owner?: string;
  transferred: (text: string) => void;
};

export function Lifecycle({ app, owner, transferred }: Props) {
  const [open, setOpen] = useState<"transfer" | "delete">();
  const close = () => setOpen(undefined);
  return (
    <>
      <h2 className="subhead">Propriété et suppression</h2>
      {!owner && (
        <p>
          Le compte de {app.ownerName} est désactivé dans cette organisation. Les membres peuvent toujours ouvrir
          l’application, mais personne ne peut plus la publier ni gérer ses accès. Vous administrez l’organisation.
          Confiez l’application à un membre actif ou supprimez-la.
        </p>
      )}
      <ul className="records">
        <li>
          <div>
            <strong>Transférer la propriété</strong>
            <small>
              Le nouveau propriétaire gérera les accès et les publications.
              {owner && " Vous garderez un rôle d’éditeur."}
            </small>
          </div>
          <button className="button" aria-haspopup="dialog" onClick={() => setOpen("transfer")}>
            Transférer
          </button>
        </li>
        <li>
          <div>
            <strong>Supprimer l’application</strong>
            <small>Ses versions, ses accès et toutes ses données seront effacés définitivement.</small>
          </div>
          <button className="button danger" aria-haspopup="dialog" onClick={() => setOpen("delete")}>
            Supprimer
          </button>
        </li>
      </ul>
      {open === "transfer" && <Transfer app={app} owner={owner} transferred={transferred} close={close} />}
      {open === "delete" && <DeleteApp app={app} close={close} />}
    </>
  );
}

function Transfer({ app, owner, transferred, close }: Props & { close: () => void }) {
  const { data, error, retry } = useLoad((signal) => call("members", {}, {}, signal));
  const { busy, error: failure, run } = useMutation();
  const [target, setTarget] = useState("");
  const candidates = data?.members.filter((member) => !member.disabled && member.id !== owner);
  const selected = candidates?.find((member) => member.id === target);
  return (
    <Dialog title="Transférer la propriété" close={close} busy={busy} stage={Boolean(candidates)}>
      {!candidates ? (
        <Loading error={error} retry={retry} />
      ) : !candidates.length ? (
        <p>Aucun autre membre actif dans cette organisation. Invitez d’abord la personne concernée.</p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!selected) return;
            void run(async () => {
              await call("transfer", { slug: app.slug }, { userId: selected.id });
              close();
              transferred(`Propriété transférée à ${selected.name}.`);
            });
          }}
        >
          <p>
            Cette personne décidera seule des accès, des publications et de la suppression de {app.name}.
            {owner && " Elle seule pourra vous rendre la propriété."}
          </p>
          <p>Le transfert supprime les accès invités et le lien visiteur. Les autres rôles individuels et
            l’accès collectif restent en place.</p>
          <p>Les tâches seront suspendues. Les secrets, les connexions propres à l’app et les autorisations
            d’échange seront supprimés. Le nouveau propriétaire devra vérifier les services et leurs accès.</p>
          <label>
            Nouveau propriétaire
            <select data-autofocus required value={target} onChange={(event) => setTarget(event.target.value)}>
              <option value="">Choisir un membre actif</option>
              {candidates.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name} · {member.email}
                </option>
              ))}
            </select>
          </label>
          <Failure error={failure} />
          <div className="actions">
            <button type="button" className="button" disabled={busy} onClick={close}>
              Annuler
            </button>
            <button className="button primary" disabled={busy || !selected}>
              Transférer
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function DeleteApp({ app, close, deleted }: { app: Target; close: () => void; deleted?: () => void }) {
  const { busy, error, run } = useMutation();
  const [confirm, setConfirm] = useState("");
  return (
    <Dialog title="Supprimer l’application ?" close={close} busy={busy}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (confirm !== app.slug) return;
          void run(async () => {
            await call("deleteApp", { slug: app.slug }, { confirm });
            if (deleted) return deleted();
            // Never return to the Studio of an app that no longer exists.
            return leave(() => location.replace("/"));
          });
        }}
      >
        <p>
          <strong>{app.name}</strong> disparaîtra pour tous les membres, avec ses brouillons, ses versions,
          ses accès et ses données dans Milk. Aucune restauration n’est possible. Son adresse redeviendra disponible.
        </p>
        <label>
          <span>
            Saisissez <code className="delete-slug">{app.slug}</code> pour confirmer
          </span>
          <input
            data-autofocus
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            required
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <Failure error={error} />
        <div className="actions">
          <button type="button" className="button" disabled={busy} onClick={close}>
            Annuler
          </button>
          <button className="button destructive" disabled={busy || confirm !== app.slug}>
            {busy ? "Suppression…" : "Supprimer définitivement"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function Takeover({ app, live, transferred }: Omit<Props, "owner"> & { live?: string }) {
  return (
    <section className="panel workbench">
      <div className="row heading">
        <div>
          <small>Studio · Administration</small>
          <h1>{app.name}</h1>
        </div>
        {live && (
          <a className="button primary" href={live}>
            Ouvrir <ArrowUpRight />
          </a>
        )}
      </div>
      <Lifecycle app={app} transferred={transferred} />
    </section>
  );
}

type UnavailableProps = Pick<Props, "transferred"> & {
  slug: string;
  error: string;
  notice: string;
  retry: () => void;
};

// An administrator has no access to a private app, but can find it in the
// inventory. Offer the two ownership actions only when its owner is inactive.
export function Unavailable({ slug, error, notice, retry, transferred }: UnavailableProps) {
  const inventory = useLoad((signal) => call("inventory", {}, {}, signal));
  if (!inventory.data && !inventory.error) return <Loading error="" retry={retry} />;
  const app = inventory.data?.apps.find((item) => item.slug === slug && item.ownerDisabled);
  if (app) return <Takeover app={app} transferred={transferred} />;
  if (!notice) return <Loading error={error} retry={retry} />;
  return (
    <section className="panel notice">
      <p role="status">{notice}</p>
      <a className="button primary" href="/">
        Mes applications
      </a>
    </section>
  );
}
