import { useState } from "react";
import { FilePlus2 } from "lucide-react";
import type { AppDetail, Input, RevisionReview } from "../../../../packages/core/src/index.js";
import { Dialog, Failure } from "../ui.js";
import { call } from "./api.js";
import { date, useMutation } from "./shared.js";

export type WorkingApp = AppDetail & { review?: RevisionReview };
export type DraftProps = { app: WorkingApp; drafted(text: string, revisionId?: string): void };
export const workingId = (app: WorkingApp) => app.review?.revisionId ?? app.revisionId;
type Change = Omit<Input<"createDraft">, "revisionId" | "version">;

export function Source({ app }: Pick<DraftProps, "app">) {
  const choices = app.revisions.filter(r => r.preview && r.id !== app.revisionId && r.baseVersion === app.version);
  return (
    <label>Partir de
      <select name="base" defaultValue={workingId(app)}>
        <option value={app.revisionId}>{app.version ? "Version en ligne · v" + app.version : "Dernier brouillon"}</option>
        {choices.map(r => <option value={r.id} key={r.id}>Brouillon · {r.id.slice(0, 8)} · {date(r.createdAt)}</option>)}
      </select>
    </label>
  );
}

export async function makeDraft({ app, drafted }: DraftProps, form: FormData, change: Change) {
  const { diagnostics, revisionId } = await call("createDraft", { slug: app.slug }, {
    version: app.version, revisionId: String(form.get("base") ?? workingId(app)), ...change,
  });
  const errors = diagnostics?.filter(d => d.severity === "error").length;
  drafted("Brouillon " + revisionId.slice(0, 8) + " créé. " + (errors
    ? "Consultez les points bloquants avant publication." : "Ouvrez l’aperçu pour le tester."), revisionId);
}

export function DraftButton({ app, drafted, service, api }: DraftProps & { service?: "email" | "storage"; api?: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useMutation();
  return <>
    <button className="button" onClick={() => setOpen(true)}>
      <FilePlus2 /> {api ? "Ajouter au brouillon" : service ? service === "email" ? "Ajouter l’envoi à un brouillon" : "Ajouter le stockage à un brouillon" : "Nouveau brouillon"}
    </button>
    {open && <Dialog title="Créer un brouillon" close={() => setOpen(false)} busy={busy}>
      <form onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void run(async () => {
          await makeDraft({ app, drafted }, form, api ? { api } : service === "email" ? { email: true }
            : service === "storage" ? { storage: { visibility: form.get("visibility") === "team" ? "team" : "personal" } } : {});
          setOpen(false);
        });
      }}>
        <Source app={app} />
        {service === "storage" && <label>Visibilité des nouveaux fichiers
          <select name="visibility"><option value="personal">Personnels</option><option value="team">Équipe</option></select>
        </label>}
        {api && <p>L’action <code>{api}</code> sera déclarée dans <code>services.api</code>. L’agent pourra l’utiliser avec le SDK. L’autorisation et la publication restent nécessaires pour appeler le service.</p>}
        <p>{service && <>Milk ajoutera la déclaration du service dans <code>milk.yaml</code>. Votre agent pourra ensuite utiliser le SDK pour l’intégrer. </>}
          L’aperçu utilise des données de test isolées. La version en ligne restera inchangée.</p>
        <Failure error={error} />
        <button className="button primary" disabled={busy}>{busy ? "Création…" : "Créer le brouillon"}</button>
      </form>
    </Dialog>}
  </>;
}
