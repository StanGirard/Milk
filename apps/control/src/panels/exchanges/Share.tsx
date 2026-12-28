import { useState } from "react";
import { ArrowUpRight, ChartNoAxesColumn, FilePlus2, Plus, ShieldCheck } from "lucide-react";
import type { AppExport } from "../../../../../packages/core/src/index.js";
import { Dialog, Failure } from "../../ui.js";
import { call } from "../api.js";
import { makeDraft } from "../Draft.js";
import { Confirm, useMutation } from "../shared.js";
import { Operation } from "./Operation.js";
import { describe, modes, Permissions, type Access, type Props } from "./shared.js";

type ShareProps = Props & { refresh(message: string): void };

function paired(value: string) {
  const match = /^milk:([^:\s]+):([^:\s]+)$/.exec(value.trim());
  if (!match) return;
  try {
    const id = decodeURIComponent(match[1]), ownerId = decodeURIComponent(match[2]);
    if (id.length <= 128 && ownerId.length <= 128) return { id, ownerId };
  } catch { /* malformed pairing code */ }
}

function Grant({ catalog, app, refresh, operation, grant, close }: ShareProps & {
  operation: string; grant?: Access; close(): void;
}) {
  const { busy, run, error } = useMutation();
  const candidates = catalog.projects.filter(p => !catalog.grants.some(g =>
    g.definition.operation === operation && g.project.id === p.id));
  const [selected, select] = useState(candidates.length ? "" : "pair");
  const [code, setCode] = useState("");
  const [interactive, setInteractive] = useState(grant?.definition.interactive ?? true);
  const [scheduled, setScheduled] = useState(grant?.definition.scheduled ?? false);
  const live = catalog.exports[operation];
  const project = grant?.project ?? candidates.find(p => p.id === selected);
  const target = project ? { id: project.id, ownerId: project.ownerId } : selected === "pair" ? paired(code) : undefined;
  const valid = target && target.id !== catalog.project.id && (interactive || scheduled) &&
    (!grant || grant.definition.interactive !== interactive || grant.definition.scheduled !== scheduled);
  const verb = grant ? "Mettre à jour l’accès" : "Autoriser l’application";
  return <Dialog title={verb} close={close} busy={busy}>
    <form className="exchange-form" onSubmit={event => {
      event.preventDefault();
      if (!valid || !target) return;
      void run(async () => {
        await call("grantExchange", { slug: app.slug }, { revisionId: catalog.revisionId, version: catalog.version,
          operation, target, interactive, scheduled, revision: grant?.revision });
        refresh("Accès enregistré pour " + operation + ". L’autre application peut maintenant l’utiliser depuis Échanges.");
        close();
      });
    }}>
      <div className="exchange-summary">
        <strong>{operation} · v{catalog.version}</strong>
        <span>{describe(live)}</span>
      </div>
      {!grant && <label>Application à autoriser
        <select value={selected} onChange={event => select(event.target.value)} required>
          <option value="">Choisir une application…</option>
          {candidates.map(p => <option value={p.id} key={p.id}>{p.name} · /{p.slug}</option>)}
          <option value="pair">Utiliser un code d’application…</option>
        </select>
      </label>}
      {project ? <p><strong>{project.name}</strong> · /{project.slug}<br />Propriétaire · {project.ownerName}</p> :
        selected === "pair" && <label>Code d’application
          <input required value={code} spellCheck={false} autoComplete="off" placeholder="milk:…" maxLength={1024}
            onChange={event => setCode(event.target.value)} />
          <small>Copiez le code dans Échanges → Recevoir sur l’autre projet. Vérifiez son origine avant de valider.</small>
          {code.trim() && !target && <span className="danger">Le code est incomplet ou invalide.</span>}
          {target && <small>Projet · {target.id}<br />Propriétaire · {target.ownerId}</small>}
        </label>}
      <Permissions type={live.type} {...{ interactive, scheduled, setInteractive, setScheduled }} />
      <p>{live.type === "insert"
        ? "Les membres de cette application pourront créer des lignes dans votre table d’équipe."
        : "L’application pourra obtenir le résultat de ce calcul. Les relevés déjà enregistrés resteront chez elle."}
        {" "}L’autorisation s’applique immédiatement à la version publiée et aux suivantes qui gardent la même opération.</p>
      <Failure error={error} />
      <button className="button primary" disabled={!valid || busy}><ShieldCheck />{busy ? "Enregistrement…" : verb}</button>
    </form>
  </Dialog>;
}

function same(a: AppExport, b: AppExport) {
  if (a.table !== b.table) return false;
  if (a.type === "insert") return b.type === "insert" && a.fields.length === b.fields.length && a.fields.every(key => b.fields.includes(key));
  return b.type === "metric" && a.aggregate === b.aggregate && a.column === b.column &&
    Object.keys(a.where ?? {}).length === Object.keys(b.where ?? {}).length &&
    Object.entries(a.where ?? {}).every(([key, value]) => b.where?.[key] === value);
}

export function Share(props: ShareProps) {
  const { app, catalog, review, refresh } = props;
  const [edit, setEdit] = useState<{ initial?: string }>();
  const [access, setAccess] = useState<{ operation: string; grant?: Access }>();
  const own = app.role === "owner";
  const tables = Object.values(review.schema?.tables ?? {}).some(table => table.visibility !== "personal");
  const live = catalog.version ? catalog.exports : {};
  const draft = review.exports ?? {};
  const operations = [...new Set([...Object.keys(draft), ...Object.keys(live)])];
  return <div className="exchange-stack">
    <article className="sheet">
      <div className="exchange-head">
        <h3>Opérations proposées</h3>
        {tables && <button className="button primary" onClick={() => setEdit({})}><Plus />Nouvelle opération</button>}
      </div>
      {!operations.length && <div className="exchange-empty">
        <ChartNoAxesColumn />
        <strong>{tables ? "Que voulez-vous partager ?" : "Commencez par une table d’équipe"}</strong>
        <span>{tables ? "Par exemple, partagez le total des ventes ou acceptez de nouvelles commandes. Les lignes existantes ne sont jamais exposées." :
          "Ajoutez une table d’équipe ou de relevés pour partager un indicateur. Les données personnelles restent privées."}</span>
        {!tables && <a className="button" href="#donnees">Ouvrir les données <ArrowUpRight /></a>}
      </div>}
      {operations.map(name => {
        const published = live[name], proposed = draft[name];
        const operation = proposed ?? published;
        const changed = published && proposed && !same(published, proposed);
        const grants = catalog.grants.filter(g => g.definition.operation === name);
        return <section className="exchange-item" key={name}>
          <div className="exchange-row">
            {operation.type === "metric" ? <ChartNoAxesColumn /> : <FilePlus2 />}
            <div>
              <strong>{name}</strong>
              <small>{describe(operation)}</small>
              {changed && <small>En ligne · {describe(published)}</small>}
            </div>
            <span className={"tag " + (!published || !proposed || changed ? "pending" : "live")}>
              {!published ? "À publier" : !proposed ? "Retrait prévu" : changed ? "Modification prévue" : "En ligne"}
            </span>
          </div>
          <div className="actions">
            {published && own && <button className="button primary" onClick={() => setAccess({ operation: name })}>Autoriser une app</button>}
            {proposed && <button className="button" onClick={() => setEdit({ initial: name })}>Modifier</button>}
            {proposed && <Confirm label="Retirer" title={"Retirer " + name + " ?"} action={() =>
              makeDraft(props, new FormData(), { exportAction: { name, definition: null } })}>
              <p>Un brouillon sera créé. La publication retirera tous les accès à cette opération.</p>
            </Confirm>}
          </div>
          {!published && <p>Publiez cette version avant d’autoriser une autre application.</p>}
          {published && (!proposed || changed) && <p className="exchange-warning">
            Tout accès à l’opération en ligne prendra fin à la publication de ce brouillon.
          </p>}
          {own && grants.map(g => <div className="exchange-row access" key={g.revision}>
            <ShieldCheck />
            <div><strong>{g.project.name}</strong> · /{g.project.slug}
              <small>{modes(g.definition)} · {g.project.ownerName}</small>
            </div>
            <div className="actions">
              <button className="button" onClick={() => setAccess({ operation: name, grant: g })}>Modifier l’accès</button>
              <Confirm label="Révoquer" title={"Retirer l’accès à " + g.project.name + " ?"} danger action={async () => {
                await call("grantExchange", { slug: app.slug }, { revisionId: catalog.revisionId, version: catalog.version, operation: name,
                  target: { id: g.project.id, ownerId: g.project.ownerId }, interactive: false, scheduled: false, revision: g.revision });
                refresh("Accès à " + name + " retiré pour " + g.project.name + ".");
              }}><p>Les prochains appels à <strong>{name}</strong> seront refusés immédiatement.
                Les données déjà enregistrées seront conservées. Pour reprendre les échanges, il faudra autoriser à nouveau cette app et publier un nouveau lien.</p></Confirm>
            </div>
          </div>)}
        </section>;
      })}
    </article>
    <aside className="exchange-help">
      <ShieldCheck />
      <div><strong>Le propriétaire choisit qui a accès</strong>
        <p>Préparez une opération dans un brouillon puis publiez-la. Le propriétaire autorise ensuite une application.
          Son équipe pourra accepter l’opération dans Échanges → Recevoir.</p></div>
    </aside>
    {edit && <Operation {...props} {...edit} close={() => setEdit(undefined)} />}
    {access && <Grant {...props} {...access} close={() => setAccess(undefined)} />}
  </div>;
}
