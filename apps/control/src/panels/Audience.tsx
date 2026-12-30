import { Building2 } from "lucide-react";
import type { Output } from "../../../../packages/core/src/index.js";
import { CopyLine } from "../ui.js";
import { call } from "./api.js";
import { Confirm } from "./shared.js";

type Props = {
  slug: string;
  name: string;
  enabled: boolean;
  url?: string;
  visibility?: Output<"publicAccess"> | null;
  refresh(text: string): void;
};

export function Audience({ slug, name, enabled, url, visibility, refresh }: Props) {
  return <section className="sheet team-audience" aria-label="Accès collectif">
    <div className="row flow">
      <div>
        <strong><Building2 /> Toute l’organisation · {name}</strong>
        <small>{enabled
          ? "Accès Utilisateur pour les membres actuels et futurs. Les rôles individuels restent en place."
          : "Accès collectif désactivé. Vous pouvez choisir les membres un par un."}</small>
      </div>
      <Confirm label={enabled ? "Retirer l’accès collectif" : "Ouvrir à l’organisation"}
        title={enabled ? "Retirer l’accès collectif ?" : "Autoriser toute l’organisation ?"}
        danger={enabled} action={async () => {
          const result = await call("setAudience", { slug }, { organization: !enabled });
          refresh(result.organization ? "Accès collectif activé." : "Accès collectif retiré. Les autres accès restent en place.");
        }}>
        {enabled ? <p>Les membres de <strong>{name}</strong> sans rôle individuel perdront leur accès avec leur compte Milk.
          Les rôles individuels, les accès invités et le lien visiteur restent inchangés.</p> :
          <p>Chaque membre actuel ou futur de <strong>{name}</strong> pourra utiliser l’application en ligne,
            modifier les données partagées et lancer les actions autorisées. Seuls les éditeurs et le propriétaire
            ont accès au code et aux brouillons. Aucun e-mail ne sera envoyé.</p>}
      </Confirm>
    </div>
    {enabled && url && visibility && <>
      <CopyLine value={url} label={visibility.shareId ? "le lien de l’application" : "le lien privé"} />
      <small>Transmettez ce lien aux membres. Aucun e-mail envoyé par Milk.
        {visibility.shareId && (visibility.passwordProtected ? " Il est aussi accessible aux visiteurs avec le mot de passe." :
          " Il est aussi accessible aux visiteurs sans connexion.")}</small>
    </>}
  </section>;
}
