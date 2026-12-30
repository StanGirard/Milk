import { useState } from "react";
import { CircleCheck, UserRound } from "lucide-react";
import type { AppDetail, AppMember, Input, WorkspaceMember } from "../../../../packages/core/src/index.js";
import { useOrganization } from "../organizations.js";
import { CopyLine, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { Audience } from "./Audience.js";
import { Guests } from "./Guests.js";
import { localDemo } from "./local.js";
import { PublicAccess } from "./PublicAccess.js";
import { Confirm } from "./shared.js";
import { memberAccess, publishedLink, type AccessSources } from "./sharing.js";
import "./sharing.css";

type Props = {
  app: AppDetail;
  owner: string;
  target: string;
  select(id: string): void;
  refresh(text: string): void;
};
type Role = Input<"grant">["role"];
const roles = { owner: "Propriétaire", editor: "Éditeur", viewer: "Utilisateur" };

function capabilities(role: Role, published: boolean) {
  if (!published) return "L’éditeur peut consulter le code et préparer des brouillons. Vous seul pouvez publier.";
  return role === "editor"
    ? "L’éditeur peut utiliser l’app, modifier les données partagées, lancer les actions autorisées et préparer des brouillons à partir du code. Vous seul pouvez publier."
    : "L’utilisateur peut modifier les données partagées et lancer les actions autorisées. Les relevés des tâches restent en lecture seule. Aucun accès au Studio.";
}

function OtherAccess({ access }: { access: ReturnType<typeof memberAccess> }) {
  return <>
    {access.guest === "enabled" && <small>Cette adresse est aussi autorisée sur la page des invités, avec une identité distincte.</small>}
    {access.guest === "paused" && <small>Cette adresse reste autorisée comme invitée. La connexion est en pause.</small>}
    {access.guest === "unknown" && <small>Accès invité à vérifier.</small>}
    {access.visitor === "public" && <small>Le lien de l’app est aussi ouvert aux visiteurs en lecture seule, sans connexion.</small>}
    {access.visitor === "protected" && <small>Le mot de passe ouvre aussi le lien de l’app aux visiteurs en lecture seule.</small>}
    {access.visitor === "unknown" && <small>Visibilité du lien visiteur à vérifier.</small>}
  </>;
}

function Person({ app, members, target, select, refresh, sources, url }: Pick<Props, "app" | "target" | "select" | "refresh"> & {
  members: WorkspaceMember[]; sources: AccessSources; url?: string;
}) {
  const org = useOrganization();
  const [proposed, propose] = useState<Role>();
  const selected = members.find(m => m.id === target);
  const direct = app.members.find(m => m.id === selected?.id)?.role;
  const access = selected && memberAccess(selected, direct, sources);
  const role = proposed ?? (direct === "editor" || !url ? "editor" : "viewer");
  const collective = !direct && sources.organization && role === "viewer";
  const label = direct ? "Modifier le rôle" : collective ? "Ajouter un accès individuel" : "Accorder l’accès";
  if (!members.length) return <p>Aucun autre membre actif. {org?.isAdmin
    ? <a href="/members" className="text-link">Inviter un collègue dans l’organisation</a>
    : "Demandez à un administrateur d’inviter votre collègue dans l’organisation."}</p>;
  return <>
    {selected && access && <div className="share-result" data-allowed={!!access.role} aria-live="polite">
      <strong>{access.role ? <CircleCheck /> : <UserRound />}
        {!access.role ? selected.name + (access.organization === false ? " n’a pas accès avec ce compte Milk." : " n’a pas de rôle individuel.") :
          selected.name + (url ? " peut ouvrir la v" + app.version : " peut préparer des brouillons") +
            " · " + roles[access.role]}</strong>
      {direct && <small>Rôle individuel{access.organization && " et accès Utilisateur par l’organisation"}.</small>}
      {access.organization === undefined && <small>Accès collectif à vérifier.</small>}
      {!direct && access.organization && <small>Accès par l’organisation. Aucun rôle individuel nécessaire pour utiliser l’app.</small>}
      <OtherAccess access={access} />
      {access.role && url && access.visitor !== "unknown" && <>
        <small>Envoyez ce lien à {selected.name}. Aucun e-mail envoyé par Milk.
          {access.visitor === "off" ? " Le lien seul ne donne aucun droit." : " La connexion Milk active les droits du membre."}</small>
        <CopyLine key={selected.id} value={url} label={access.visitor === "off" ? "le lien privé" : "le lien de l’application"} />
      </>}
    </div>}
    <div className="share-picker">
      <div>
        <label htmlFor="share-member">Membre</label>
        <select id="share-member" value={selected?.id ?? ""} onChange={event => {
          propose(undefined);
          select(event.target.value);
        }}>
          <option value="">Choisir un collègue</option>
          {members.map(m => <option key={m.id} value={m.id}>{m.name} · {m.email}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor="share-role">Rôle</label>
        <select id="share-role" disabled={!selected} value={role} onChange={event => propose(event.target.value === "editor" ? "editor" : "viewer")}>
          {url && <option value="viewer">Utilisateur</option>}
          <option value="editor">Éditeur</option>
        </select>
      </div>
      {!selected && <button className="button primary" disabled>Accorder l’accès</button>}
      {selected && role !== direct &&
        <Confirm primary={!collective} label={label} title="Confirmer l’accès" action={async () => {
          await call("grant", { slug: app.slug, userId: selected.id }, { role });
          refresh("Accès mis à jour.");
        }}>
          <p><strong>{selected.name}</strong> ({selected.email}) aura le rôle individuel « {roles[role]} » dans <strong>{app.name}</strong>.</p>
          <p>{capabilities(role, !!url)}</p>
          {direct === "editor" && <p>Cette personne perdra l’accès au code et aux brouillons.</p>}
          {sources.organization && <p>Ce rôle restera valable même si vous retirez l’accès collectif.</p>}
          <small>Aucun e-mail ne sera envoyé. Les autres accès ne changent pas.</small>
        </Confirm>}
    </div>
    <p>{capabilities(role, !!url)}</p>
  </>;
}

function Individual({ app, member, sources, select, refresh }: Pick<Props, "app" | "select" | "refresh"> & {
  member: AppMember; sources: AccessSources;
}) {
  const remaining = memberAccess(member, undefined, sources);
  return <li>
    <div><strong>{member.name}</strong><small>{member.email}</small></div>
    <span>{roles[member.role]}</span>
    {member.role !== "owner" && <Confirm label="Retirer" danger title="Retirer le rôle individuel ?" action={async () => {
      await call("remove", { slug: app.slug, userId: member.id }, {});
      select(member.id);
      refresh("Rôle individuel retiré.");
    }}>
      <p><strong>{member.name}</strong> ({member.email}) perdra son rôle « {roles[member.role]} » dans {app.name}.
        {member.role === "editor" && " Le Studio et les brouillons ne seront plus accessibles."}</p>
      <p>{remaining.organization === undefined ? "Impossible de vérifier l’accès collectif. S’il est actif, cette personne restera Utilisateur." :
        remaining.organization ? "L’accès Utilisateur reste actif par l’organisation. Cette personne pourra toujours modifier les données partagées et lancer les actions autorisées." :
          "Cette personne perdra son accès avec ce compte Milk."}</p>
      <OtherAccess access={remaining} />
    </Confirm>}
  </li>;
}

export function Access({ app: initial, owner, target, select, refresh }: Props) {
  const { slug } = initial;
  const org = useOrganization();
  const url = publishedLink(location.origin, initial);
  // Direct grants can change in another tab without changing the app version.
  const detail = useLoad(signal => call("detail", { slug }, {}, signal));
  const members = useLoad(signal => call("members", {}, {}, signal));
  const audience = useLoad(async signal => org && url ? call("audience", { slug }, {}, signal) : null);
  const visibility = useLoad(async signal => org && url ? call("publicAccess", { slug }, {}, signal) : null);
  const directory = useLoad(async signal => !localDemo && url ? call("guests", { slug }, {}, signal) : null);
  const app = detail.data;
  if (!app) return <Loading {...detail} />;
  if (app.slug !== slug || app.role !== "owner" || app.version !== initial.version ||
      (visibility.data && (visibility.data.version !== app.version || visibility.data.revisionId !== app.revisionId))) {
    return <Loading error="La version ou vos droits ont changé. Actualisez le Studio avant de partager." retry={() => refresh("")} />;
  }
  const sources: AccessSources = {
    organization: org && url ? audience.data?.organization : false,
    visitors: url ? visibility.data ?? undefined : null,
    directory: url && !localDemo ? directory.data : null,
  };
  const active = members.data?.members.filter(m => !m.disabled);
  return <div className="sharing">
    <section className="sheet share-person" aria-labelledby="share-title">
      <div className="row flow">
        <h2 id="share-title">Partager avec un collègue</h2>
        {url && <span className="tag live">En ligne · v{app.version}</span>}
      </div>
      {!url && <p>Avant la première publication, seuls les éditeurs peuvent vous aider. Le lien de l’app sera disponible après publication.</p>}
      {active ? <Person app={app} members={active.filter(m => m.id !== owner)} target={target}
        sources={sources} url={url} select={select} refresh={refresh} /> : <Loading {...members} />}
      <details className="direct-grants" open={app.members.length <= 5}>
        <summary>Rôles individuels <span className="count">{app.members.length}</span></summary>
        <ul className="records">
          {app.members.map(member => <Individual key={member.id} member={member} app={app} sources={sources}
            select={select} refresh={refresh} />)}
        </ul>
      </details>
    </section>
    {org && url && (audience.data ? <Audience slug={slug} name={org.name} enabled={audience.data.organization}
      url={active?.some(m => m.id === target) ? undefined : url} visibility={visibility.data}
      refresh={refresh} /> : <Loading {...audience} />)}
    {url && <>
      <h3>Accès externes</h3>
      {!localDemo && <Guests slug={slug} {...directory} members={active} roles={app.members} sources={sources} />}
      {org && (visibility.data ? <PublicAccess slug={slug} url={url} data={visibility.data} refresh={refresh} /> :
        <Loading {...visibility} />)}
    </>}
    <details className="share-sdk">
      <summary>Identifier une personne dans le code</summary>
      <p>Utilisez <code>await milk.auth.getUser()</code>. Un visiteur a l’identifiant <code>public</code>.
        Les invités ont une identité distincte de leur compte Milk.</p>
    </details>
  </div>;
}
