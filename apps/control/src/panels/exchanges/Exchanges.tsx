import { useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Clock3, RefreshCw, ShieldCheck } from "lucide-react";
import { Loading } from "../../ui.js";
import { call, useLoad } from "../api.js";
import { workingId, type DraftProps } from "../Draft.js";
import { date } from "../shared.js";
import { Receive } from "./Receive.js";
import { Share } from "./Share.js";
import type { Props } from "./shared.js";
import "./exchanges.css";

const log = { ok: "Réussi", failed: "Échec", replayed: "Déjà traité" };
function Activity({ catalog }: Props) {
  return <div className="sheet">
    <h3>Derniers appels en ligne</h3>
    <p>Les données envoyées et les résultats restent privés. Les simulations ne génèrent aucun appel.</p>
    {!catalog.events.length && <div className="exchange-empty">
      <Clock3 /><strong>Aucun échange pour le moment</strong>
      <span>Les appels apparaîtront ici dès la première utilisation en ligne.</span>
    </div>}
    {catalog.events.map((row, i) => <div className="exchange-row" key={i}>
      {row.direction === "in" ? <ArrowDownLeft /> : <ArrowUpRight />}
      <div><strong>{row.operation}</strong> · {row.direction === "in" ? "Appel reçu de" : "Appel vers"} /{row.peer}
        <small>{row.mode === "scheduled" ? "Tâche" : "Application"} · {date(row.createdAt)}</small>
      </div>
      <span className={"tag " + (row.status === "failed" ? "pending" : "live")}>{log[row.status]}</span>
    </div>)}
  </div>;
}

export function Exchanges(props: DraftProps) {
  const { app } = props;
  const { slug, version } = app;
  const revisionId = workingId(app);
  const [notice, setNotice] = useState("");
  const [section, select] = useState<string>(() => history.state?.exchange?.slug === slug ? history.state.exchange.tab : "");
  const { data, error, retry } = useLoad(async signal => {
    const [catalog, review] = await Promise.all([
      call("exchanges", { slug }, {}, signal),
      app.review ?? call("review", { slug, revisionId }, {}, signal),
    ]);
    return { catalog, review };
  }, { keep: true });
  if (!data) return <Loading error={error} retry={retry} />;
  const { review, catalog } = data;
  if (catalog.version !== version || catalog.revisionId !== app.revisionId || review.version !== version ||
      review.revisionId !== revisionId || !["draft", "live"].includes(review.state)) {
    return <Loading error="Une autre version est en ligne. Rechargez le Studio." retry={() => location.reload()} />;
  }
  const owner = app.role === "owner";
  const tabs = owner ? ["Recevoir", "Partager", "Activité"] : ["Recevoir", "Partager"];
  const active = tabs.includes(section) ? section :
    catalog.offers.length || review.exchanges?.length ? "Recevoir" : "Partager";
  function show(tab: string) {
    history.replaceState({ ...history.state, exchange: { slug, tab } }, "");
    select(tab);
    setNotice("");
  }
  const refresh = (message: string) => {
    setNotice(message);
    retry();
  };
  return <section className="exchanges" aria-label="Échanges entre applications">
    <div className="exchange-head">
      <h2>Échanges entre applications</h2>
      <button className="icon-button" aria-label="Actualiser les échanges" onClick={() => refresh("")}><RefreshCw /></button>
    </div>
    <p>Partagez un chiffre ou acceptez un envoi depuis une autre application de l’organisation. Chaque équipe garde la main sur ses données.</p>
    <div className="switcher" role="group" aria-label="Échanges">
      {tabs.map(tab => <button key={tab} onClick={() => show(tab)} aria-pressed={tab === active}>{tab}</button>)}
    </div>
    {notice && <p className="exchange-notice" role="status"><ShieldCheck />{notice}</p>}
    {review.state === "draft" && active !== "Activité" && <div className="exchange-next">
      <span>Brouillon <code>{revisionId.slice(0, 8)}</code> · échanges simulés</span>
      <a href="#versions" className="text-link">Vérifier et publier <ArrowUpRight /></a>
    </div>}
    {active === "Partager" ? <Share {...props} {...data} refresh={refresh} /> :
      active === "Recevoir" ? <Receive {...props} {...data} /> : <Activity {...props} {...data} />}
  </section>;
}
