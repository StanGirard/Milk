import "./workspace.css";
import { useState, type FormEvent } from "react";
import { routes, type Output } from "../../../packages/core/src/index.js";
import { ConnectAgent, type FreshToken } from "./agents.js";
import { useOptions, useOrganization } from "./organizations.js";
import { KeyRound, Mail, Search, UserPlus } from "lucide-react";
import type { Actor, CliToken, InventoryItem, WorkspaceMember } from "./model.js";
import { lastSeen, request, useAction, useResource } from "./api.js";
import { CopyLine, Dialog, Failure, Loading, useFocusAfterRefresh } from "./ui.js";

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString("fr-FR", {
    dateStyle: "medium",
    timeStyle: "short",
  });

interface IssueProps {
  close: () => void;
  onMint?: (token: FreshToken) => void;
  onInvite?: () => void;
}

function Issue({ close, onMint, onInvite }: IssueProps) {
  const organization = useOrganization();
  const [issued, setIssued] = useState<{ token: string; expiresAt: string; email?: string }>();
  const [sent, setSent] = useState(false);
  const [validation, setValidation] = useState("");
  const { run, pending, error } = useAction();
  const isCli = !!onMint;
  const title = isCli ? "Nouveau jeton CLI" : "Inviter un membre";
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("value")).trim();
    const member = !isCli && lastSeen<{ members: WorkspaceMember[] }>("/members")?.members
      .find((member) => member.email === value.toLowerCase());
    setValidation(!member ? "" : member.disabled
      ? `${member.name} fait déjà partie de l’équipe, mais son compte est désactivé. Réactivez-le dans Membres.`
      : `${member.name} fait déjà partie de l’équipe.`);
    if (member) return;
    void run(
      async () => {
        const result = await request<{ token: string; expiresAt: string }>(
          isCli ? "/tokens" : "/invites",
          "POST",
          isCli ? { name: value } : { email: value },
        );
        if (isCli) {
          const { id, token, expiresAt } = routes.mintToken.output.parse(result);
          setIssued({ token, expiresAt });
          onMint({ id, name: value, token });
        } else {
          setIssued({ ...routes.invite.output.parse(result), email: value });
          onInvite?.();
        }
      },
      isCli
        ? "Création impossible. Vérifiez le nom du jeton."
        : "Invitation impossible. Vérifiez l’adresse et vos droits.",
    );
  }

  return (
    <Dialog title={title} close={close} busy={pending} stage={!!issued}>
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
            autoFocus
            label={isCli ? "le jeton" : "le lien d’invitation"}
            value={isCli ? issued.token : `${location.origin}/join#token=${encodeURIComponent(issued.token)}`}
          />
          <small>Expire le {formatTime(issued.expiresAt)}</small>
          {issued.email && !sent && <SendInvitation send={() => run(async () => {
            const response = await request("/invites/email", "POST", { token: issued.token, email: issued.email });
            if (response.ok !== true) throw new Error();
            setSent(true);
            onInvite?.();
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
              ? "Ce jeton permet à un terminal ou à un agent d’utiliser Milk en votre nom."
              : "Créez un lien réservé à cette adresse. Vous pourrez ensuite le copier et l’envoyer vous-même."}
          </p>
          {isCli ? (
            <label>
              Nom du jeton
              <input data-autofocus name="value" required maxLength={120} pattern=".*\S.*" placeholder="Ordinateur de travail"
                autoComplete="off" />
            </label>
          ) : (
            <label>
              Adresse e-mail
              <input data-autofocus name="value" type="email" required maxLength={254} autoComplete="off"
                onInput={() => setValidation("")} />
            </label>
          )}
          <Failure error={validation || error} />
          <button className="button primary" disabled={pending}>
            {pending ? "Un instant…" : isCli ? "Créer le jeton" : "Créer le lien"}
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
        <button className="button" data-autofocus disabled={pending} onClick={close}>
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
          {pending ? "Un instant…" : value.label}
        </button>
      </div>
    </Dialog>
  );
}

export function Tokens() {
  const organization = useOrganization();
  const { data, error, retry } = useResource<{ tokens: CliToken[] }>("/tokens", { keep: true });
  const [creating, setCreating] = useState(false);
  const [fresh, setFresh] = useState<FreshToken>();
  const [confirm, setConfirm] = useState<Confirmation>();
  const [notice, setNotice] = useState("");
  const heading = useFocusAfterRefresh<HTMLHeadingElement>(data);
  function revoke(token: CliToken) {
    setConfirm({
      title: "Révoquer ce jeton ?",
      detail: `Les terminaux et les agents qui utilisent « ${token.name} » (créé le ${formatTime(token.createdAt)}) perdront leur accès. Cette action est définitive.`,
      label: "Révoquer",
      destructive: true,
      action: async () => {
        await request("/tokens/" + encodeURIComponent(token.id), "DELETE");
        if (fresh?.id === token.id) setFresh(undefined);
        setNotice(`Le jeton « ${token.name} » est révoqué.`);
        retry();
      },
    });
  }
  return (
    <div className="panel workspace tokens-page">
      <div className="row heading">
        <h1>Jetons CLI</h1>
        <button className="button primary" onClick={() => setCreating(true)}>
          <KeyRound />
          Nouveau jeton
        </button>
      </div>
      <p>
        Un jeton permet à un terminal ou à un agent d’utiliser Milk en votre nom pendant 30 jours. Créez-en un par
        appareil.
        {organization && (
          <> Vos jetons restent liés à <strong>{organization.name}</strong>, même si vous changez d’organisation
            dans le navigateur.</>
        )}
      </p>
      <ConnectAgent fresh={fresh} create={() => setCreating(true)} />
      <h2 className="subhead" ref={heading} tabIndex={-1}>Jetons actifs</h2>
      <p className="feedback" role="status">{notice}</p>
      {!data || error ? (
        <Loading error={error} retry={retry} />
      ) : !data.tokens.length ? (
        <p className="notice">Vous n’avez pas encore de jeton.</p>
      ) : (
        <ul className="records">
          {data.tokens.map((token) => (
            <li key={token.id}>
              <div>
                <strong id={"token-" + token.id}>{token.name}</strong>
                <small>
                  Créé le {formatTime(token.createdAt)} · Expire le {formatTime(token.expiresAt)}
                </small>
              </div>
              <button className="button danger" aria-describedby={"token-" + token.id} onClick={() => revoke(token)}>
                Révoquer
              </button>
            </li>
          ))}
        </ul>
      )}
      {creating && (
        <Issue close={() => setCreating(false)} onMint={(token) => {
          setFresh(token);
          setNotice("");
          retry();
        }} />
      )}
      {confirm && <Confirm value={confirm} close={() => setConfirm(undefined)} />}
    </div>
  );
}

function Inventory() {
  const { data, error, retry } = useResource<{ apps: InventoryItem[] }>("/admin/apps", { keep: true });
  if (!data || error) return <Loading error={error} retry={retry} />;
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
                <strong>{app.name}</strong> · {app.version ? "v" + app.version : "Brouillon"}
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
  const [query, setQuery] = useState("");
  const { data, error, retry } = useResource<{ members: WorkspaceMember[] }>("/members", { keep: true });
  const [confirm, setConfirm] = useState<Confirmation>();
  if (!data || error) return <Loading error={error} retry={retry} />;
  // The server sorts by code point, which puts É after Z.
  const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const match = normalize(query.trim());
  const members = data.members.filter(m => !match || normalize(m.name + " " + m.email).includes(match))
    .toSorted((a, b) => a.name.localeCompare(b.name, "fr"));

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
      <div className="directory-header row">
        <h2>{data.members.length} membre{data.members.length === 1 ? "" : "s"}</h2>
        <div className="search"><Search />
          <input type="search" aria-label="Rechercher un membre" placeholder="Nom ou e-mail" value={query} onChange={e => setQuery(e.currentTarget.value)} />
        </div>
      </div>
      {match && members.length === 0 && <p role="status">Aucune personne ne correspond à la recherche.</p>}
      <ul className="records members">
        {members.map((member) => (
          <li key={member.id}>
            <div className="member-info">
              <span className="avatar" aria-hidden="true" data-initials={member.name.trim().split(/\s+/).slice(0, 2).map(p => p[0]).join("")} />
              <div><strong id={"member-" + member.id}>{member.name}</strong>
              {member.id === user.id && " (vous)"}
              <small>{member.email}</small></div>
            </div>
            <span className={member.disabled ? "danger" : ""}>
              {member.isAdmin ? "Admin" : "Membre"}{member.disabled && " · Compte désactivé"}
            </span>
            {member.id !== user.id && (
              <div className="actions">
                {!member.disabled && (
                  <button className="button" aria-describedby={"member-" + member.id}
                    onClick={() => change(member, "isAdmin")}>
                    {member.isAdmin ? "Retirer les droits admin" : "Nommer admin"}
                  </button>
                )}
                <button
                  className={member.disabled ? "button" : "button danger"}
                  aria-describedby={"member-" + member.id}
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
  const { data, error, retry } = useResource<Output<"pendingInvites">>("/invites", { keep: true });
  const [confirm, setConfirm] = useState<Confirmation>();
  const list = useFocusAfterRefresh<HTMLDivElement>(data);
  if (!data || error) return <Loading error={error} retry={retry} />;
  if (!data.invites.length)
    return (
      <div className="notice" ref={list} tabIndex={-1}>
        <h2>Aucune invitation en attente.</h2>
        <p>Une invitation reste valable 24 heures. Elle disparaît de cette liste une fois acceptée ou expirée.</p>
      </div>
    );
  return (
    <div ref={list} tabIndex={-1}>
      <ul className="records">
        {data.invites.map(invite => (
          <li key={invite.id}>
            <div>
              <strong id={"invite-" + invite.id}>{invite.email ?? "Lien sans adresse réservée"}</strong>
              <small>{invite.sent ? "E-mail envoyé" : "Lien créé"} · Expire le {formatTime(invite.expiresAt)}</small>
            </div>
            <button className="button danger" aria-describedby={"invite-" + invite.id} onClick={() => setConfirm({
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
    </div>
  );
}

export function Members({ user }: { user: Actor }) {
  const [section, setSection] = useState("Membres");
  const [inviting, setInviting] = useState(false);
  const [invited, setInvited] = useState(0);
  return (
    <div className="panel workspace team">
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
        ? <PendingInvitations key={invited} /> : <Directory user={user} />}
      {inviting && (
        <Issue close={() => setInviting(false)} onInvite={() => {
          setInvited((n) => n + 1);
          setSection("Invitations");
        }} />
      )}
    </div>
  );
}
