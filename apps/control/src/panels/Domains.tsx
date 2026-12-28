import { useState, type FormEvent } from "react";
import { z } from "zod";
import { routes } from "../../../../packages/core/src/index.js";
import { request, useAction } from "../api.js";
import { CopyLine, Failure, Loading } from "../ui.js";
import { useLoad } from "./api.js";
import { Confirm } from "./shared.js";
import { Zones } from "./Zones.js";
import "./domains.css";

const hostname = z.string().max(247).regex(
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/i,
);
const domain = routes.addDomain.output.extend({ host: hostname });
const list = routes.domains.output.extend({ domains: z.array(domain), inactive: z.array(hostname).optional() });
type Domain = z.infer<typeof domain>;

function Records({ host, target, challenge }: Domain) {
  return (
    <div className="dns">
      <p>Ajoutez ces deux enregistrements chez votre fournisseur DNS. La propagation peut prendre plusieurs heures.</p>
      <p>Demandez à la personne qui héberge Milk de relier ce nom au serveur et d’activer son certificat HTTPS.
        Si le DNS reste en attente plus de 24 heures, une autre application pourra réserver ce nom.</p>
      <div>
        <strong>TXT</strong>
        <small>Nom</small><CopyLine label="le nom TXT" value={"_milk." + host} />
        <small>Valeur</small><CopyLine label="la valeur TXT" value={challenge} />
      </div>
      <div>
        <strong>CNAME</strong>
        <small>Nom</small><CopyLine label="le nom CNAME" value={host} />
        <small>Cible</small><CopyLine label="la cible CNAME" value={target} />
      </div>
    </div>
  );
}

interface DomainActions {
  path: string;
  refresh: (message: string) => void;
}

function RemoveAlias({ host, path, refresh }: DomainActions & { host: string }) {
  return (
    <Confirm label="Supprimer" danger title="Supprimer le domaine ?" action={async () => {
      const result = await request(path, "DELETE", { host });
      if (result.ok !== true) throw new Error();
      refresh(`Domaine ${host} supprimé. Pensez à retirer les enregistrements DNS.`);
    }}>
      <p>La réservation de {host} sera libérée. L’adresse Milk restera accessible.</p>
    </Confirm>
  );
}

function Alias({ item, path, refresh }: DomainActions & { item: Domain }) {
  const { host, verified } = item;
  const { run, error, pending } = useAction();
  const [waiting, setWaiting] = useState(false);
  return (
    <article className="sheet">
      <div className="row flow">
        <strong>{host}</strong>
        <span className={verified ? "tag live" : "tag pending"}>{verified ? "Vérifié" : "En attente"}</span>
      </div>
      {verified ? (
        <>
          <CopyLine value={"https://" + host} label="l’adresse vérifiée" />
          {item.zone ? <small>Domaine de l’organisation · {item.zone}</small> : <details><summary>Configuration DNS</summary><Records {...item} /></details>}
        </>
      ) : item.zone ? <p>Le domaine {item.zone} doit être vérifié de nouveau.</p> : <Records {...item} />}
      <Failure error={error} />
      {waiting && !error && <p role="status">Enregistrements introuvables. Vérifiez les valeurs DNS puis réessayez plus tard.</p>}
      <div className="actions">
        {!pending && <RemoveAlias host={host} path={path} refresh={refresh} />}
        {!verified && !item.zone && (
          <button className="button primary" disabled={pending} onClick={() => run(async () => {
            const result = domain.parse(await request(path + "/verify", "POST", { host }));
            if (result.host !== host) throw new Error();
            if (result.verified) refresh(`Domaine ${host} vérifié.`);
            else setWaiting(true);
          }, "Vérification impossible. Contrôlez les enregistrements DNS et réessayez.")}>
            {pending ? "Vérification…" : "Vérifier le DNS"}
          </button>
        )}
      </div>
    </article>
  );
}

export function Domains({ slug }: { slug: string }) {
  const path = "/apps/" + encodeURIComponent(slug) + "/domains";
  const { data, error, retry } = useLoad(async (signal) =>
    list.parse(await request(path, "GET", {}, signal)), { keep: true });
  const add = useAction();
  const [notice, setNotice] = useState("");
  function refresh(message: string) {
    setNotice(message);
    retry();
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const host = String(new FormData(form).get("host")).trim().toLowerCase();
    if (!hostname.safeParse(host).success) return;
    void add.run(async () => {
      domain.parse(await request(path, "POST", { host }));
      form.reset();
      refresh(`Domaine ${host} ajouté. Configurez le DNS ci-dessous.`);
    }, "Ajout impossible. Vérifiez l’adresse et assurez-vous qu’elle est disponible.");
  }
  return (
    <>
      <h2>Domaines personnalisés</h2>
      <p>Une adresse vérifiée redirige vers <code>/apps/{slug}</code>. La connexion à Milk et les droits
        d’accès restent obligatoires. L’application ne devient pas publique.</p>
      {!data ? <Loading error={error} retry={retry} /> : (
        <div className="stack">
          {data.managed && (
            <div className="sheet">
              <strong>Adresse Milk</strong>
              <CopyLine value={"https://" + data.managed} label="l’adresse Milk" />
            </div>
          )}
          {data.allowCustom !== false && <Zones slug={slug} refresh={refresh} />}
          {data.allowCustom !== false && <h3>Relier une adresse individuelle</h3>}
          {data.allowCustom !== false && <form className="row flow domain-form" onSubmit={submit}>
            <label>Sous-domaine
              <input name="host" placeholder="outil.exemple.fr" required maxLength={247}
                autoCapitalize="none" spellCheck={false} autoComplete="off"
                onChange={(event) => {
                  const field = event.currentTarget;
                  field.setCustomValidity(hostname.safeParse(field.value.trim()).success
                    ? "" : "Saisissez un sous-domaine complet, comme outil.exemple.fr, sans https:// ni chemin.");
                }} />
            </label>
            <button className="button primary" disabled={add.pending}>{add.pending ? "Ajout…" : "Ajouter"}</button>
          </form>}
          <Failure error={add.error} />
          {notice && <small role="status">{notice}</small>}
          {data.allowCustom !== false && !data.domains.length && !data.inactive?.length &&
            <div className="sheet">Aucun domaine personnalisé pour cette application.</div>}
          {data.inactive?.map(host => (
            <article key={host} className="sheet">
              <strong>{host}</strong>
              <p>Cette réservation est inactive avec la configuration actuelle de Milk.</p>
              <RemoveAlias host={host} path={path} refresh={refresh} />
            </article>
          ))}
          {data.domains.map((item) => <Alias key={item.host} item={item} path={path} refresh={refresh} />)}
        </div>
      )}
    </>
  );
}
