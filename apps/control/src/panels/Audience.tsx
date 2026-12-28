import { AudienceSchema } from "../../../../packages/core/src/index.js";
import { request, RequestError, useAction } from "../api.js";
import { useOrganization } from "../organizations.js";
import { Failure, Loading } from "../ui.js";
import { useLoad } from "./api.js";

export function Audience({ slug }: { slug: string }) {
  const organization = useOrganization();
  const path = "/apps/" + encodeURIComponent(slug) + "/audience";
  const { data, error, retry } = useLoad(async (signal) => {
    try {
      return AudienceSchema.parse(await request(path, "GET", {}, signal));
    } catch (reason) {
      if (reason instanceof RequestError && reason.status === 404) return null;
      throw reason;
    }
  });
  const change = useAction();
  if (data === null) return null;
  if (!data) return <Loading error={error} retry={retry} />;
  return (
    <div className="sheet">
      <div className="row flow">
        <strong>Toute l’organisation · {organization?.name}</strong>
        <button className={data.organization ? "button primary" : "button"} role="switch"
          aria-label="Accès pour toute l’organisation" aria-checked={data.organization}
          disabled={change.pending} onClick={() => change.run(async () => {
            AudienceSchema.parse(await request(path, "PUT", { organization: !data.organization }));
            retry();
          }, "Impossible de modifier l’accès. Vérifiez vos droits.")}>
          {data.organization ? "Accès activé" : "Accès désactivé"}
        </button>
      </div>
      <p>Les membres actuels et futurs pourront utiliser l’application, modifier les données partagées et lancer les actions autorisées.
        Les accès individuels restent valables si vous désactivez cette option.
        Seuls les éditeurs et le propriétaire ont accès au code.</p>
      <Failure error={change.error} />
    </div>
  );
}
