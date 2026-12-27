import { useState, type FormEvent } from "react";
import { routes, type Output } from "../../../packages/core/src/index.js";
import { useOptions, useOrganization } from "./organizations.js";
import { KeyRound, Mail, UserPlus } from "lucide-react";
import type { Actor, CliToken, InventoryItem, WorkspaceMember } from "./model.js";
import { request, useAction, useResource } from "./api.js";
import { CopyLine, Dialog, Failure, Loading } from "./ui.js";

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString("fr-FR", {
    dateStyle: "medium",
    timeStyle: "short",
  });

interface IssueProps {
  close: () => void;
  onMint?: () => void;
}

function Issue({ close, onMint }: IssueProps) {
  const organization = useOrganization();
  const [issued, setIssued] = useState<{ token: string; expiresAt: string; email?: string }>();
  const [sent, setSent] = useState(false);
  const { run, pending, error } = useAction();
  const isCli = !!onMint;
  const title = isCli ? "Nouveau jeton CLI" : "Inviter un membre";
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("value")).trim();
    void run(
      async () => {
        const result = await request<{ token: string; expiresAt: string }>(
          isCli ? "/tokens" : "/invites",
          "POST",
          isCli ? { name: value } : { email: value },
        );
        const issued = isCli ? routes.mintToken.output.parse(result) : routes.invite.output.parse(result);
        setIssued({ ...issued, email: isCli ? undefined : value });
        onMint?.();
      },
      isCli
        ? "Création impossible. Vérifiez le nom du jeton."
        : "Invitation impossible. Vérifiez l’adresse et vos droits.",
    );
  }

  return (
    <Dialog title={title} close={close} busy={pending}>
      {organization && <p>Organisation · <strong>{organization.name}</strong></p>}
      {issued ? (
        <div className="stack">
          <p role="status">
            {isCli
              ? "Copiez ce jeton maintenant. Il ne sera plus affiché. Gardez-le secret."
              : sent ? `Invitation envoyée à ${issued.email}.`
              : `Lien à usage unique réservé à ${issued.email}. Partagez-le en privé.`}
          </p>
          <CopyLine
            label={isCli ? "le jeton" : "le lien d’invitation"}
            value={isCli ? issued.token : `${location.origin}/join#token=${encodeURIComponent(issued.token)}`}
          />
          <small>Expire le {formatTime(issued.expiresAt)}</small>
          {issued.email && !sent && <SendInvitation send={() => run(async () => {
            const response = await request("/invites/email", "POST", { token: issued.token, email: issued.email });
            if (response.ok !== true) throw new Error();
            setSent(true);
          }, "L’envoi a échoué.")} pending={pending} />}
          {error && <Failure error={error + " Copiez le lien pour le transmettre vous-même."} />}
          <button className="button primary" disabled={pending} onClick={close}>
            Terminé
          </button>
        </div>
      ) : (
        <form onSubmit={submit}>
          <p>
            {isCli
              ? "Ce jeton permet d’utiliser Milk en votre nom depuis le terminal."
              : "Créez un lien réservé à cette adresse. Vous pourrez ensuite le copier et l’envoyer vous-même."}
          </p>
          {isCli ? (
            <label>
              Nom du jeton
              <input name="value" required pattern=".*\S.*" placeholder="Ordinateur de travail" />
            </label>
          ) : (
            <label>
              Adresse e-mail
              <input name="value" type="email" required />
            </label>
          )}
          <Failure error={error} />
          <button className="button primary" disabled={pending}>
            {isCli ? "Créer le jeton" : "Créer le lien"}
          </button>
        </form>
      )}
    </Dialog>
  );
}

function SendInvitation({ send, pending }: { send: () => void; pending: boolean }) {
  const options = useOptions();
  if (!options?.email) return null;
  return (
    <button className="button" disabled={pending} onClick={send}>
      <Mail />{pending ? "Envoi en cours…" : "Envoyer par e-mail"}
    </button>
  );
}

interface Confirmation {
  title: string;
  detail: string;
  label: string;
  action: () => Promise<void>;
  destructive?: boolean;
}

function Confirm({ value, close }: { value: Confirmation; close: () => void }) {
  const { run, pending, error } = useAction();
  return (
    <Dialog title={value.title} close={close} busy={pending}>
      <p>{value.detail}</p>
      <Failure error={error} />
      <div className="actions">
        <button className="button" disabled={pending} onClick={close}>
          Annuler
        </button>
        <button
          className={value.destructive ? "button destructive" : "button primary"}
          disabled={pending}
          onClick={() =>
            run(async () => {
              await value.action();
              close();
            }, "Modification refusée. Vérifiez vos droits et actualisez la page.")
          }
        >
          {value.label}
        </button>
      </div>
    </Dialog>
  );
}

export function Tokens() {
  const organization = useOrganization();
  const { data, error, retry } = useResource<{ tokens: CliToken[] }>("/tokens");
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation>();
  function revoke(token: CliToken) {
    setConfirm({
      title: "Révoquer ce jeton ?",
      detail: `Les terminaux qui utilisent « ${token.name} » (créé le ${formatTime(token.createdAt)}) perdront leur accès. Cette action est définitive.`,
      label: "Révoquer",
      destructive: true,
      action: async () => {
        await request("/tokens/" + encodeURIComponent(token.id), "DELETE");
        retry();
      },
    });
  }
  return (
    <div className="panel">
      <div className="row heading">
        <h1>Jetons CLI</h1>
        <button className="button primary" onClick={() => setCreating(true)}>
          <KeyRound />
          Nouveau jeton
        </button>
      </div>
      {organization && (
        <p>Ces jetons restent liés à <strong>{organization.name}</strong>, même si vous changez
          d’organisation dans le navigateur.</p>
      )}
      <p>
        Créez un jeton par appareil. Dans votre terminal, lancez <code>milk login {location.origin}</code> et
        saisissez le jeton à l’invite.
      </p>
      {!data || error ? (
        <Loading error={error} retry={retry} />
      ) : !data.tokens.length ? (
        <p className="notice">Vous n’avez pas encore de jeton.</p>
      ) : (
        <ul className="records">
          {data.tokens.map((token) => (
            <li key={token.id}>
              <div>
                <strong>{token.name}</strong>
                <small>
                  Créé le {formatTime(token.createdAt)} · Expire le {formatTime(token.expiresAt)}
                </small>
              </div>
              <button className="button danger" onClick={() => revoke(token)}>
                Révoquer
              </button>
            </li>
          ))}
        </ul>
      )}
      {creating && <Issue close={() => setCreating(false)} onMint={retry} />}
      {confirm && <Confirm value={confirm} close={() => setConfirm(undefined)} />}
    </div>
  );
}

function Inventory() {
  const { data, error, retry } = useResource<{ apps: InventoryItem[] }>("/admin/apps");
  if (!data) return <Loading error={error} retry={retry} />;
  return (
    <>
      <p>
        Cet inventaire recense les applications de l’équipe. Seules les applications partagées avec vous ou
        que vous possédez s’ouvrent depuis votre espace.
      </p>
      {!data.apps.length ? (
        <p className="notice">Aucune application publiée.</p>
      ) : (
        <ul className="records">
          {data.apps.map((app) => (
            <li key={app.slug}>
              <div>
                <strong>{app.name}</strong> · v{app.version}
                <small>
                  {app.slug} · {app.ownerName}
                </small>
              </div>
              <small>Modifiée le {formatTime(app.updatedAt)}</small>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Directory({ user }: { user: Actor }) {
  const { data, error, retry } = useResource<{ members: WorkspaceMember[] }>("/members");
  const [confirm, setConfirm] = useState<Confirmation>();
  if (!data || error) return <Loading error={error} retry={retry} />;

  function change(member: WorkspaceMember, field: "disabled" | "isAdmin") {
    const identity = `${member.name} (${member.email})`;
    const [label, detail, destructive] =
      field === "disabled"
        ? member.disabled
          ? ["Réactiver", "pourra de nouveau accéder à son espace.", false]
          : ["Désactiver", "perdra l’accès à cette organisation, y compris via ses jetons CLI.", true]
        : member.isAdmin
          ? ["Retirer les droits", "ne pourra plus gérer l’équipe ni consulter l’inventaire.", true]
          : [
              "Accorder les droits",
              "pourra inviter et désactiver des membres, gérer leurs droits et voir tout l’inventaire.",
              false,
            ];
    setConfirm({
      title: `${label} ?`,
      detail: `${identity} ${detail}`,
      label,
      destructive,
      action: async () => {
        await request("/members/" + encodeURIComponent(member.id), "PATCH", { [field]: !member[field] });
        retry();
      },
    });
  }

  return (
    <>
      <ul className="records">
        {data.members.map((member) => (
          <li key={member.id}>
            <div>
              <strong>{member.name}</strong>
              {member.id === user.id && " (vous)"}
              <small>{member.email}</small>
            </div>
            <span className={member.disabled ? "danger" : ""}>
              {member.isAdmin ? "Admin" : "Membre"} · {member.disabled ? "Compte désactivé" : "Compte actif"}
            </span>
            {member.id !== user.id && (
              <div className="actions">
                {!member.disabled && (
                  <button className="button" onClick={() => change(member, "isAdmin")}>
                    {member.isAdmin ? "Retirer les droits admin" : "Nommer admin"}
                  </button>
                )}
                <button
                  className={member.disabled ? "button" : "button danger"}
                  onClick={() => change(member, "disabled")}
                >
                  {member.disabled ? "Réactiver" : "Désactiver"}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {confirm && <Confirm value={confirm} close={() => setConfirm(undefined)} />}
    </>
  );
}

function PendingInvitations() {
  const { data, error, retry } = useResource<Output<"pendingInvites">>("/invites");
  const [confirm, setConfirm] = useState<Confirmation>();
  if (!data || error) return <Loading error={error} retry={retry} />;
  if (!data.invites.length) return <p className="notice">Aucune invitation en attente.</p>;
  return (
    <>
      <ul className="records">
        {data.invites.map(invite => (
          <li key={invite.id}>
            <div>
              <strong>{invite.email ?? "Lien sans adresse réservée"}</strong>
              <small>{invite.sent ? "E-mail envoyé" : "Lien créé"} · Expire le {formatTime(invite.expiresAt)}</small>
            </div>
            <button className="button danger" onClick={() => setConfirm({
              title: "Révoquer cette invitation ?",
              detail: "Le lien" + (invite.email ? " pour " + invite.email : "") + " cessera immédiatement de fonctionner.",
              label: "Révoquer", destructive: true,
              action: async () => {
                await request("/invites/" + encodeURIComponent(invite.id), "DELETE");
                retry();
              },
            })}>Révoquer</button>
          </li>
        ))}
      </ul>
      {confirm && <Confirm value={confirm} close={() => setConfirm(undefined)} />}
    </>
  );
}

export function Members({ user }: { user: Actor }) {
  const [section, setSection] = useState("Membres");
  const [inviting, setInviting] = useState(false);
  return (
    <div className="panel">
      <div className="row heading">
        <h1>Équipe</h1>
        <button className="button primary" onClick={() => setInviting(true)}>
          <UserPlus />
          Inviter
        </button>
      </div>
      <div className="switcher team-sections" role="group" aria-label="Gestion de l’équipe">
        {["Membres", "Invitations", "Inventaire"].map(item => (
          <button key={item} aria-pressed={section === item} onClick={() => setSection(item)}>{item}</button>
        ))}
      </div>
      {section === "Inventaire" ? <Inventory /> : section === "Invitations"
        ? <PendingInvitations key={String(inviting)} /> : <Directory user={user} />}
      {inviting && <Issue close={() => setInviting(false)} />}
    </div>
  );
}
