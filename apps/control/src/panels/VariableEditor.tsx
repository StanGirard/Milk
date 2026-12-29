import { useState } from "react";
import type { Input, Output, ResourceProject } from "../../../../packages/core/src/index.js";
import { CopyLine, Dialog, Failure } from "../ui.js";
import { call } from "./api.js";
import { ProjectPicker } from "./ProjectAccess.js";
import { useMutation } from "./shared.js";
import "./services.css";

export type Variable = Output<"resources">["variables"][number];
type Props = {
  slug?: string; variable?: Variable; admin: boolean; projects: ResourceProject[]; owned: string[]; fixed?: boolean;
  saved(message: string, created?: { app?: string; name: string }): void; close(): void;
};
export function VariableEditor({ slug, variable, projects, owned, admin, fixed, saved, close }: Props) {
  const [target, set] = useState(variable?.app ?? (variable ? "" : slug ?? (admin ? "" : owned[0] ?? "")));
  const [allowed, change] = useState<Input<"setTeamVariable">["allowed"]>(() =>
    variable?.allowed === null ? null : projects.filter(p => variable?.allowed?.includes(p.id))
      .map(({ id, ownerId }) => ({ id, ownerId })));
  const { busy, run, error } = useMutation();
  const [name, setName] = useState(variable?.name ?? "");
  return <Dialog title={variable ? "Modifier la variable" : "Ajouter une variable"} close={close} busy={busy}>
    <form autoComplete="off" className="api-variable" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const previewValue = String(form.get("preview") ?? "");
      void run(async () => {
        const input = {
          value: String(form.get("value")), ...(previewValue && { previewValue }), revision: variable?.revision,
        };
        if (target) await call("setVariable", { slug: target, name }, input);
        else await call("setTeamVariable", { name }, { ...input, allowed });
        saved(name + " enregistrée · " + (target ? "/" + target : "Organisation") + ".", { name, app: target || undefined });
      });
    }}>
      {variable || fixed ? <small className="api-scope">{target ? "Application · /" + target : "Organisation"}</small> :
        <label>Disponible pour
          <select value={target} onChange={event => set(event.target.value)}>
            {admin && <option value="">Organisation</option>}
            {projects.filter(p => owned.includes(p.slug)).map(p =>
              <option key={p.id} value={p.slug}>App · {p.name} (/{p.slug})</option>)}
          </select>
        </label>}
      <small className="api-warning">Les utilisateurs autorisés de l’app pourront lire cette valeur. Pour une clé ou un jeton, utilisez « Ajouter un secret ».</small>
      <label>Nom
        <input data-autofocus={!variable || undefined} readOnly={!!variable} required value={name} onChange={event => setName(event.target.value.toUpperCase())}
          pattern="[A-Z][A-Z0-9_]*" maxLength={63} placeholder="SITE_TITLE" title="Majuscules, chiffres et tirets bas" spellCheck={false} />
      </label>
      <label>Valeur en production
        <textarea required data-autofocus={!!variable || undefined} rows={2} name="value" defaultValue={variable?.value}
          placeholder="Tableau des ventes" maxLength={4096} />
      </label>
      <label>Valeur en aperçu (facultatif)
        <textarea rows={2} name="preview" defaultValue={variable?.previewValue} placeholder="Ventes de démonstration" maxLength={4096} />
      </label>
      <small>Si ce champ reste vide, l’aperçu utilise <code>milk/fixtures.json</code> ou renvoie <code>null</code>. La valeur de production ne sera jamais reprise.</small>
      {!target && <ProjectPicker variable projects={projects} allowed={allowed} change={change} />}
      <CopyLine label="la lecture de la variable" value={'await milk.env.get(' + JSON.stringify(name || "SITE_TITLE") + ')'} />
      <Failure error={error} />
      <button className="button primary" disabled={busy}>{busy ? "Enregistrement…" : "Enregistrer la variable"}</button>
    </form>
  </Dialog>;
}
