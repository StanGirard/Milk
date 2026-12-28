import { useState } from "react";
import { ArrowDownLeft, ArrowUpRight, ChartNoAxesColumn, Clock3, Code2, FilePlus2, Inbox } from "lucide-react";
import { AppAliasSchema, type AppImport } from "../../../../../packages/core/src/index.js";
import { metricFormatter, type MetricFormat } from "../../../../../packages/core/src/trends.js";
import { FormatField } from "../metric-format.js";
import { CopyLine, Dialog, Failure, Loading } from "../../ui.js";
import { call, useLoad } from "../api.js";
import { makeDraft } from "../Draft.js";
import { Confirm, useMutation } from "../shared.js";
import { Schedule } from "./Schedule.js";
import { AliasField, DraftNote, modes, Permissions, type Link, type Offer, type Props } from "./shared.js";

const labels = { ready: "Autorisé", simulated: "Simulation locale", missing: "Accès manquant", changed: "À réassocier" };
const readable = (key: string) => key[0].toUpperCase() + key.slice(1).replaceAll("_", " ");
const target = (item: Offer, link: Link) =>
  link.definition.operation === item.definition.operation && link.definition.source === item.definition.source;

function snippet(name: string, operation: AppImport) {
  if (operation.type === "metric") return 'const { value, simulated } = await milk.apps.call("' + name + '");';
  const fields = Object.fromEntries(Object.entries(operation.fields).map(([field, type]) =>
    [field, type === "number" ? 1 : type === "boolean" ? true : "Exemple"]));
  return 'const data = ' + JSON.stringify(fields, null, 2) + ';\n' +
    '// Garder la même clé si cet envoi doit être réessayé.\nconst requestId = crypto.randomUUID();\n' +
    'const { id, simulated } = await milk.apps.call("' + name + '", data, { idempotencyKey: requestId });';
}

type Configure = { offer: Offer; current?: Link };
function Import({ offer, current, close, ...props }: Props & Configure & { close(): void }) {
  const { app, review } = props;
  const { project, definition } = offer;
  const { busy, run, error } = useMutation();
  const layout = useLoad(signal => call("exchangeLayout", { slug: app.slug, revisionId: review.revisionId }, {}, signal));
  const [name, setName] = useState(current?.name ?? definition.operation);
  const [interactive, setInteractive] = useState(definition.interactive && (current?.definition.interactive || !current?.definition.scheduled || !definition.scheduled));
  const [scheduled, setScheduled] = useState(definition.scheduled && (current ? current.definition.scheduled || !definition.interactive : !definition.interactive));
  const [place, setPlace] = useState<boolean>();
  const [label, setLabel] = useState<string>();
  const [unit, setUnit] = useState<MetricFormat>();
  const [replace, setReplace] = useState(!current || current.fixture !== "ready" || current.definition.type !== definition.type);
  const [sample, setSample] = useState("42");
  const metric = definition.type === "metric";
  const installed = layout.data?.cards.find(card => card.name === current?.name);
  const format = unit ?? installed?.format ?? "number";
  const show = interactive && !!layout.data?.direct && (place ?? (current ? !!installed : true));
  const title = label ?? installed?.label ?? (name ? readable(name) : "");
  const duplicate = !current && review.exchanges?.some(item => item.name === name);
  const valid = layout.data && (interactive || scheduled) && !duplicate && AppAliasSchema.safeParse(name).success &&
    (!show || title.trim().length > 0) && (!replace || !metric || (sample.trim() !== "" && Number.isFinite(Number(sample))));
  return <Dialog title={current ? "Configurer le lien" : "Utiliser cette opération"} close={close} busy={busy}>
    {!layout.data ? <Loading error={layout.error} retry={layout.retry} /> :
    <form className="exchange-form" onSubmit={event => {
      event.preventDefault();
      if (!valid) return;
      void run(async () => {
        await makeDraft(props, new FormData(), { importAction: {
          name, definition: { ...definition, interactive, scheduled },
          card: show ? title.trim() : installed ? null : undefined,
          format: show && metric ? format : undefined,
          sample: !replace ? undefined : metric ? { value: Number(sample) } : { id: "test-local" },
        } });
        close();
      });
    }}>
      <div className="exchange-summary">
        <strong>{project.name} · {definition.operation}</strong>
        <span>{metric ? "Lecture d’un indicateur" : "Envoi de données · " + Object.keys(definition.fields).join(", ")} · {project.ownerName}</span>
      </div>
      <AliasField label="Nom dans cette application" name={name} setName={setName} fixed={!!current} />
      {duplicate && <p className="danger">Ce nom est déjà utilisé. Choisissez un autre nom local.</p>}
      {name && !AppAliasSchema.safeParse(name).success && <p className="danger">Choisissez un identifiant valide et non réservé.</p>}
      <Permissions type={definition.type} available={definition} {...{ interactive, scheduled, setInteractive, setScheduled }} />
      {interactive && (layout.data.direct ? <div className="exchange-options">
        <label><input type="checkbox" checked={show} onChange={event => setPlace(event.target.checked)} />
          {metric ? "Afficher une carte dans l’application" : "Ajouter un formulaire dans l’application"}</label>
        {show ? <>
          <label className="exchange-input">Titre dans l’application
            <input maxLength={80} required value={title} onChange={e => setLabel(e.target.value)} />
          </label>
          {metric && <FormatField value={format} change={setUnit} />}
          <small>{installed ? "Milk mettra à jour le bloc dans index.html." :
            "Milk ajoutera un bloc en bas de la page. Essayez-le dans le brouillon."}</small>
        </> : <small>{installed ? "La carte sera retirée du brouillon. " : ""}La fonction restera disponible depuis le SDK.</small>}
      </div> : <p>Cette interface doit être reconstruite. Utilisez le SDK dans le projet pour intégrer l’opération.</p>)}
      {current?.fixture === "ready" && current.definition.type === definition.type && <div className="exchange-options">
        <label><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} />Remplacer l’exemple du brouillon</label>
      </div>}
      {replace && metric && <label>Valeur d’exemple
        <input type="number" step="any" value={sample} required onChange={e => setSample(e.target.value)} />
        <small>{show && sample && Number.isFinite(Number(sample)) ? "Dans l’aperçu · " + metricFormatter(format)(Number(sample)) + ". " : ""}
          Cette valeur est fictive. La source sera consultée après publication.</small>
      </label>}
      {!metric && <p>Les essais du brouillon renvoient un reçu fictif. Une fois en ligne, les membres pourront ajouter une ligne dans {project.name}.</p>}
      {scheduled && <p>Une fois le lien créé, choisissez « Planifier un relevé » pour conserver l’historique de cet indicateur.</p>}
      <DraftNote review={review} />
      <Failure error={error} />
      <button className="button primary" disabled={!valid || busy}>{busy ? "Création…" : "Créer le brouillon"}</button>
    </form>}
  </Dialog>;
}

export function Receive(props: Props) {
  const { catalog, review } = props;
  const [configure, open] = useState<Configure>();
  const linked = review.exchanges ?? [];
  const offers = catalog.offers.filter(offer => !linked.some(link => target(offer, link)));
  const code = "milk:" + encodeURIComponent(catalog.project.id) + ":" + encodeURIComponent(catalog.project.ownerId);
  return <div className="exchange-stack">
    {!!offers.length && <article className="sheet">
      <h3>Proposées à cette application</h3>
      {offers.map(offer => <div key={offer.definition.contract} className="exchange-row">
        {offer.definition.type === "metric" ? <ChartNoAxesColumn /> : <FilePlus2 />}
        <div><strong>{offer.definition.operation}</strong> · {offer.definition.type === "metric" ? "Indicateur" : "Ajouter une ligne"}
          <small>{offer.project.name} · /{offer.project.slug} · {modes(offer.definition)}</small>
        </div>
        <button className="button primary" onClick={() => open({ offer })}><ArrowDownLeft />Utiliser</button>
      </div>)}
    </article>}
    {(!!linked.length || !offers.length) && <article className="sheet">
      <h3>Opérations utilisées</h3>
      {!linked.length && <div className="exchange-empty">
        <Inbox /><strong>En attente d’une première autorisation</strong>
        <span>Dans l’application qui détient les données, ouvrez Échanges → Partager, puis autorisez {catalog.project.name}.</span>
      </div>}
      {linked.map(link => {
        const { name, definition, status } = link;
        const offer = catalog.offers.find(item => target(item, link));
        const allowed = status === "ready" || status === "simulated";
        const job = review.jobs.find(job => job.after?.action.type === "app_snapshot" && job.after.action.app === name);
        return <section className="exchange-item" key={name}>
          <div className="exchange-row">
            {definition.type === "metric" ? <ChartNoAxesColumn /> : <FilePlus2 />}
            <div><strong>{name}</strong> · {definition.type === "metric" ? "Indicateur" : "Ajouter une ligne"}
              <small>{offer ? offer.project.name + " · /" + offer.project.slug : "Opération " + definition.operation} · {modes(definition)}</small>
            </div>
            <span className={"tag " + (allowed ? "live" : "pending")}>{labels[status]}</span>
          </div>
          {!allowed && <p className="exchange-warning">{offer ? "L’autorisation a changé. Réassociez l’opération dans un nouveau brouillon." :
            "Demandez au propriétaire de l’application source de rétablir cet accès. Vous pourrez ensuite réassocier le lien."}</p>}
          {link.fixture !== "ready" && <p className="exchange-warning">Ajoutez une réponse de test pour simuler cet appel dans l’aperçu.</p>}
          <div className="actions">
            {offer && <button className="button" onClick={() => open({ offer, current: link })}>{allowed ? "Configurer" : "Réassocier"}</button>}
            {job ? <a className="button" href="#taches"><Clock3 />Voir les tâches</a> :
              definition.scheduled && allowed && <Schedule {...props} alias={name} />}
            {!job && <Confirm label="Retirer le lien" title={"Retirer " + name + " ?"}
              action={() => makeDraft(props, new FormData(), { importAction: { name, definition: null } })}>
              <p>La carte automatique et l’exemple seront retirés du brouillon. Vérifiez aussi les appels ajoutés à la main dans vos fichiers. La version en ligne reste inchangée.</p>
            </Confirm>}
          </div>
          {job && <small>Modifiez ou retirez la tâche {job.name} avant de retirer ce lien.</small>}
          {definition.interactive && <details>
            <summary><Code2 />Utiliser dans le code</summary>
            <CopyLine label={"l’appel à " + name} value={snippet(name, definition)} />
            <small>Les appels sont simulés en aperçu et réservés aux membres dans la version publiée.</small>
          </details>}
        </section>;
      })}
    </article>}
    <aside className="exchange-help">
      <ArrowDownLeft />
      <div><strong>Relier une application privée</strong>
        <p>Si {catalog.project.name} ne figure pas dans la liste de l’autre projet, donnez ce code à son propriétaire.
          Ce code identifie le projet et son propriétaire. Il ne donne aucun accès.</p>
        <CopyLine label="le code d’application" value={code} shown={"Code de /" + catalog.project.slug} />
      </div>
    </aside>
    {!!offers.length && <a href="#versions" className="text-link">Voir les versions <ArrowUpRight /></a>}
    {configure && <Import {...props} {...configure} close={() => open(undefined)} />}
  </div>;
}
