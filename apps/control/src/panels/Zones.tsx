import { useState } from "react";
import { CheckCircle2, ChevronDown, Globe2, Plus } from "lucide-react";
import { SlugSchema, type Output } from "../../../../packages/core/src/index.js";
import { CopyLine, Failure, Loading } from "../ui.js";
import { useOptions } from "../options.js";
import { RequestError, useAction } from "../api.js";
import { call, useLoad } from "./api.js";
import { Confirm } from "./shared.js";
import "./domains.css";

type Zone = Output<"zones">["zones"][number];

function ZoneRecords({ zone, reload }: { zone: Zone; reload: () => void }) {
  const { host, assigned, challenge, target } = zone;
  const [proof, setProof] = useState<Output<"verifyZone">>();
  const check = useAction();
  return <details className="zone-records" open={!zone.verified}>
    <summary>
      <strong>{host}</strong>
      <span className={zone.verified ? "tag live" : "tag pending"}>{zone.verified ? "DNS vérifié" : "Configuration DNS"}</span>
      {zone.verified && <span>{assigned} adresse{assigned === 1 ? "" : "s"}</span>}
    </summary>
    <p>Reliez <code>*.{host}</code> au serveur Milk avec un certificat HTTPS générique. Conservez les
      enregistrements demandés par votre hébergeur. Désactivez le proxy DNS sur le CNAME.</p>
    <div className="dns">
      <div>
        <strong>TXT · Propriété du domaine</strong>
        <small>Nom</small>
        <CopyLine label="le nom de la preuve" value={"_milk-zone." + host} />
        <small>Valeur</small>
        <CopyLine label="la preuve du domaine" value={challenge!} />
        {proof && <small>{proof.txt ? "Preuve trouvée" : "Preuve introuvable"}</small>}
      </div>
      <div>
        <strong>CNAME · Sous-domaines</strong>
        <small>Nom</small>
        <CopyLine label="le nom générique" value={"*." + host} />
        <small>Cible</small>
        <CopyLine label="la cible générique" value={target} />
        {proof && <small>{proof.wildcard ? "Cible trouvée" : "Cible introuvable"}</small>}
      </div>
    </div>
    {proof && !proof.verified && <p role="status">Gardez les deux enregistrements actifs et vérifiez à nouveau après la propagation DNS.</p>}
    <div className="actions">
      <button className="button primary" disabled={check.pending} onClick={() => check.run(async () => {
        setProof(await call("verifyZone", {}, { host }));
        reload();
      }, "Impossible de vérifier le domaine.")}>{check.pending ? "Vérification…" : "Vérifier le domaine"}</button>
      {assigned === 0 ? <Confirm label="Dissocier" title="Dissocier le domaine ?" danger action={async () => {
        await call("removeZone", {}, { host });
        reload();
      }}><p>Votre organisation ne pourra plus attribuer d’adresses sur {host}.</p></Confirm> :
        <small>Libérez {assigned === 1 ? "l’adresse attribuée" : "les " + assigned + " adresses attribuées"} avant de dissocier le domaine.</small>}
    </div>
    <Failure error={check.error} />
  </details>;
}

type ZoneProps = { slug: string; refresh: (notice: string) => void } | { slug?: undefined; refresh?: undefined };

export function TeamZones() {
  const options = useOptions();
  const [open, setOpen] = useState(() => location.hash === "#domaines");
  if (!options?.domains) return null;
  return <section className="sheet team-zones" id="domaines" aria-labelledby="team-zones-heading">
    <div className="row flow">
      <div className="app-identity">
        <span className="connector-symbol"><Globe2 /></span>
        <div><h2 id="team-zones-heading">Domaines de l’organisation</h2>
          <small>Un domaine partagé et une adresse par application</small></div>
      </div>
      <button className="button" aria-expanded={open} aria-controls="team-zones-content" onClick={() => setOpen(!open)}>
        <ChevronDown /> Gérer les domaines
      </button>
    </div>
    <div id="team-zones-content" hidden={!open}>{open && <Zones />}</div>
  </section>;
}

export function Zones({ slug, refresh }: ZoneProps) {
  const { data, error, retry } = useLoad(async signal => {
    try { return await call("zones", {}, {}, signal); }
    catch (error) {
      if (!slug && error instanceof RequestError && error.status === 503) return null;
      throw error;
    }
  }, { keep: true });
  const [selected, setSelected] = useState("");
  const [label, setLabel] = useState(slug ?? "");
  const connect = useAction();
  const assign = useAction();
  if (data === null) return <p>Les domaines personnalisés sont indisponibles. L’hébergeur peut définir <code>MILK_DOMAIN_TARGET</code> pour les activer.</p>;
  if (!data) return <Loading error={error} retry={retry} />;
  const ready = data.zones.filter(item => item.verified);
  const zone = ready.find(item => item.host === selected)?.host ?? ready[0]?.host;
  if (!zone && !data.admin) return null;
  return <section className={slug ? "sheet zones" : "zones"}>
    {slug && <h3><Globe2 /> Domaines de l’organisation</h3>}
    {zone && slug && <>
      <form className="domain-form row flow" onSubmit={event => {
        event.preventDefault();
        void assign.run(async () => {
          const result = await call("subdomain", { slug }, { label, zone });
          retry();
          refresh("Adresse attribuée · " + result.host);
        }, "Ce nom est déjà pris ou son CNAME diffère de la cible. Vérifiez le DNS ou choisissez un autre nom.");
      }}>
        <label>Nom de l’application
          <input required value={label} onChange={event => setLabel(event.currentTarget.value.toLowerCase())}
            maxLength={63} autoCapitalize="none" spellCheck={false} autoComplete="off" disabled={assign.pending} />
        </label>
        <label>Domaine vérifié
          <select value={zone} disabled={assign.pending} onChange={event => setSelected(event.currentTarget.value)}>
            {ready.map(item => <option key={item.host} value={item.host}>.{item.host}</option>)}
          </select>
        </label>
        <button className="button primary" disabled={!SlugSchema.safeParse(label).success || assign.pending}>
          <Plus /> {assign.pending ? "Attribution…" : "Attribuer"}
        </button>
      </form>
      <small className="zone-preview">{SlugSchema.safeParse(label).success
        ? "https://" + label + "." + zone
        : "Commencez par une lettre et utilisez des minuscules, des chiffres et des tirets simples."}</small>
      <Failure error={assign.error} />
    </>}
    {data.admin && <>
      {slug ? <p>Connectez un domaine une fois. Les propriétaires pourront ensuite y choisir une adresse par application sans modifier le DNS.</p> :
        <ol className="zone-guide">
          <li><strong>Choisir le domaine</strong>Utilisez de préférence une zone dédiée comme <code>apps.exemple.fr</code>.</li>
          <li><strong>Vérifier le DNS</strong>Ajoutez le TXT et le CNAME indiqués. Faites activer le certificat HTTPS générique par votre hébergeur.</li>
          <li><strong>Attribuer une adresse</strong>Dans Studio → Domaines, chaque propriétaire peut choisir un nom comme <code>ventes.apps.exemple.fr</code>.</li>
        </ol>}
      {data.zones.map(item => <ZoneRecords zone={item} key={item.host} reload={() => { retry(); refresh?.(""); }} />)}
      <form className="row flow domain-form" onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const host = String(new FormData(form).get("zone")).toLowerCase().trim();
        void connect.run(async () => {
          await call("addZone", {}, { host });
          form.reset();
          retry();
        }, "Vérifiez le domaine. Il doit vous appartenir et être disponible.");
      }}>
        <label>Domaine racine ou zone dédiée
          <input name="zone" placeholder="outils.exemple.fr" required maxLength={189} disabled={connect.pending}
            onChange={event => {
              const input = event.currentTarget;
              input.setCustomValidity(!input.value || /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/i.test(input.value.trim())
                ? "" : "Entrez le domaine seul, sans https://, astérisque ni chemin.");
            }}
            autoCapitalize="none" autoComplete="off" spellCheck={false} />
        </label>
        <button type="submit" className="button" disabled={connect.pending}><CheckCircle2 /> Connecter le domaine</button>
      </form>
      <Failure error={connect.error} />
    </>}
  </section>;
}
