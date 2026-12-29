import { useState } from "react";
import { Clock3 } from "lucide-react";
import { SchemaChangeSchema } from "../../../../../packages/core/src/schema-change.js";
import { Dialog, Failure } from "../../ui.js";
import { makeDraft } from "../Draft.js";
import { JobClock } from "../JobClock.js";
import { JobFormError, jobFromForm } from "../job-draft.js";
import { useMutation } from "../shared.js";
import { DraftNote, type Props } from "./shared.js";

// Pick a fresh name even when two long aliases share their first characters.
function unused(prefix: string, names: string[]) {
  let name = prefix.slice(0, 63);
  for (let index = 2; names.includes(name); index++) {
    const suffix = "_" + index;
    name = prefix.slice(0, 63 - suffix.length) + suffix;
  }
  return name;
}

export function Schedule({ alias, ...props }: Props & { alias: string }) {
  const { review } = props;
  const [open, toggle] = useState(false);
  const { busy, run, error } = useMutation();
  const [hint, explain] = useState("");
  const tables = review.schema?.tables ?? {};
  const name = unused("releve_" + alias, review.jobs.map(job => job.name));
  const table = unused("historique_" + alias, Object.keys(tables));
  const full = review.jobs.filter(job => job.after).length >= 12;
  if (full) return <a className="button" href="#taches">Gérer les 12 tâches</a>;
  return <>
    <button className="button schedule" onClick={() => { explain(""); toggle(true); }}>
      <Clock3 />Planifier un relevé
    </button>
    {open && <Dialog title="Planifier un relevé" close={() => toggle(false)} busy={busy}>
      <form className="exchange-form" onChange={() => explain("")} onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const schema = SchemaChangeSchema.safeParse({ type: "createTable", table: form.get("table"),
          columns: { valeur: "number" }, visibility: "report" });
        if (!schema.success) return explain("Choisissez un nom de table valide et non réservé.");
        if (Object.hasOwn(tables, schema.data.table)) return explain("Cette table existe déjà. Créez la tâche dans Tâches pour la réutiliser.");
        form.set("action", "app_snapshot");
        form.set("metric", alias);
        form.set("column", "valeur");
        try {
          const definition = jobFromForm(form, { [schema.data.table]: { visibility: "report", columns: schema.data.columns } });
          void run(async () => {
            await makeDraft(props, form, { schemaChange: schema.data, job: { name, definition } });
            toggle(false);
          });
        } catch (reason) {
          if (!(reason instanceof JobFormError)) throw reason;
          explain(reason.message);
        }
      }}>
        <div className="exchange-summary">
          <strong>{alias}</strong>
          <span>Milk conservera chaque valeur avec sa date de lecture. Seuls les membres internes de cette application pourront les consulter.</span>
        </div>
        <JobClock />
        <label>Nouvelle table de relevés
          <input name="table" required defaultValue={table} maxLength={63} pattern="[a-z][a-z0-9_]{0,62}" spellCheck={false} />
          <small>Pour écrire dans une table existante, passez par Tâches.</small>
        </label>
        <p>Le propriétaire peut tester <code>{name}</code> dans Tâches puis choisir son activation à la publication.</p>
        <DraftNote review={review} />
        <Failure error={hint || error} />
        <button className="button primary" disabled={busy}>{busy ? "Création…" : "Créer le brouillon"}</button>
      </form>
    </Dialog>}
  </>;
}
