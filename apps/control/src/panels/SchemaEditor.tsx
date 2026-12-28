import { useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { identifier, type DatabaseSchema } from "../../../../packages/core/src/index.js";
import {
  generatedColumns, reservedNames, SchemaChangeSchema, type SchemaChange,
} from "../../../../packages/core/src/schema-change.js";
import { Dialog, Failure } from "../ui.js";
import { FailureResponse } from "./api.js";
import { makeDraft, workingId, type DraftProps } from "./Draft.js";
import { columnTypes } from "./column-types.js";
import { useMutation } from "./shared.js";

type Tables = DatabaseSchema["tables"];
type Field = { key: number; name: string; type: Tables[string]["columns"][string] };
type Scope = Tables[string]["visibility"];
const access = {
  personal: "Chacun voit et modifie uniquement ses propres lignes.",
  team: "Les membres de l’application et ses invités peuvent consulter et modifier toutes les lignes.",
  report: "Les membres internes consultent les relevés. Seules les tâches ajoutent des lignes en production.",
};
type Props = DraftProps & {
  tables: Tables;
  target?: string;
  close(): void;
};
function issue(name: string, field: boolean) {
  if (!identifier.safeParse(name).success) return "Commencez par une lettre. Utilisez des minuscules non accentuées, des chiffres et le tiret bas.";
  if (reservedNames.includes(name) || (field && generatedColumns.includes(name))) return "Ce nom est réservé par Milk.";
}

export function SchemaEditor({ app, drafted, tables, target, close }: Props) {
  const { busy, run, error } = useMutation();
  const [table, setTable] = useState(target ?? "");
  const [scope, setScope] = useState<Scope>("personal");
  const [examples, setExamples] = useState(false);
  const [hint, setHint] = useState("");
  const [fields, setFields] = useState<Field[]>([{ key: 0, name: "", type: "text" }]);
  const next = useRef(1);
  const previous = target && tables[target];
  const counts = new Map<string, number>();
  for (const { name } of fields) counts.set(name, (counts.get(name) ?? 0) + 1);
  const tableError = !target && table && (issue(table, false) || (Object.hasOwn(tables, table) && "Une table porte déjà ce nom."));
  const invalid = (name: string) => name && (issue(name, true) ||
    (previous && Object.hasOwn(previous.columns, name) ? "Cette colonne existe déjà." :
    (counts.get(name) ?? 0) > 1 ? "Ce nom est utilisé deux fois." : ""));
  const change = (key: number, patch: Partial<Field>) =>
    setFields(all => all.map(field => field.key === key ? { ...field, ...patch } : field));
  function focus(key: number) {
    requestAnimationFrame(() => document.getElementById("schema-column-" + key)?.focus());
  }
  async function save(form: FormData) {
    if (tableError || fields.some(f => invalid(f.name))) return setHint("Corrigez les noms signalés.");
    const columns = Object.fromEntries(fields.map(f => [f.name, f.type]));
    const schemaChange: SchemaChange = target
      ? { type: "addColumns", table, columns }
      : { type: "createTable", table, columns, visibility: scope, examples };
    if (!SchemaChangeSchema.safeParse(schemaChange).success) return setHint("Vérifiez les noms et les types des colonnes.");
    await run(async () => {
      try {
        await makeDraft({ app, drafted(text, revisionId) {
          history.replaceState({ ...history.state, milkTable: { table, revisionId } }, "");
          drafted(text, revisionId);
        } }, form, { schemaChange });
        close();
      } catch (reason) {
        if (reason instanceof FailureResponse) {
          if (reason.code === "SCHEMA_FILE_CONFLICT") return setHint(
            "Un fichier du projet occupe déjà cet emplacement. Vérifiez le chemin du schéma ou des exemples dans le code.");
          if (reason.code === "SEED_EXISTS") return setHint(
            "Le projet contient déjà des exemples pour cette table. Décochez « Créer trois lignes fictives » pour les conserver.");
          if (reason.code === "COLUMN_LIMIT") return setHint("Cette table dépasserait la limite de 1 597 colonnes.");
        }
        throw reason;
      }
    });
  }
  return <Dialog title={target ? "Ajouter des colonnes" : "Créer une table"} busy={busy} close={close}>
    <form className="schema-form" inert={busy} onChange={() => setHint("")} onSubmit={event => {
      event.preventDefault();
      void save(new FormData(event.currentTarget));
    }}>
      <small className="schema-origin">
        {app.review?.state === "draft" ? "Brouillon · " + workingId(app).slice(0, 8) : "Version en ligne · v" + app.version}
        {target && <> · <strong>{target}</strong></>}
      </small>
      {!target && <>
        <div className="schema-first">
          <label>Nom de la table
            <input data-autofocus required maxLength={63} placeholder="commandes" spellCheck={false} autoCapitalize="none"
              value={table} onChange={event => setTable(event.target.value)} aria-invalid={!!tableError}
              aria-describedby={tableError ? "schema-error" : undefined} />
          </label>
          <label>Visibilité
            <select value={scope} onChange={event => setScope(event.target.value as Scope)}>
              <option value="personal">Personnelle</option>
              <option value="team">Équipe</option>
              <option value="report">Relevés internes</option>
            </select>
          </label>
        </div>
        {tableError && <small id="schema-error" className="danger">{tableError}</small>}
        <small aria-live="polite">{access[scope]} La visibilité est définitive après publication.</small>
      </>}
      <fieldset className="schema-fields">
        <legend>{target ? "Nouvelles colonnes" : "Colonnes"}</legend>
        {fields.map((field, index) => {
          const message = invalid(field.name);
          return <div key={field.key} className="schema-field">
            <label>
              <span className={index ? "sr" : ""}>Nom<span className="sr"> de la colonne {index + 1}</span></span>
              <input id={"schema-column-" + field.key} data-autofocus={!!target && !index || undefined}
                value={field.name} onChange={event => change(field.key, { name: event.target.value })}
                required placeholder={index ? "quantite" : "libelle"} maxLength={63} spellCheck={false} autoCapitalize="none"
                aria-invalid={!!message} aria-describedby={message ? "schema-issue-" + field.key : undefined} />
            </label>
            <label>
              <span className={index ? "sr" : ""}>Type<span className="sr"> de la colonne {index + 1}</span></span>
              <select value={field.type} onChange={event => change(field.key, { type: event.target.value as Field["type"] })}>
                {Object.entries(columnTypes).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
              </select>
            </label>
            <button type="button" className="icon-button" disabled={fields.length === 1}
              aria-label={"Retirer la colonne " + (index + 1)} onClick={() => {
                setFields(fields.filter(item => item.key !== field.key));
                focus(fields[index + 1]?.key ?? fields[index - 1].key);
              }}><X /></button>
            {message && <small id={"schema-issue-" + field.key} className="danger">{message}</small>}
          </div>;
        })}
        <button type="button" className="button" onClick={() => {
          const key = next.current++;
          setFields([...fields, { key, name: "", type: "text" }]);
          focus(key);
        }}><Plus />Ajouter une colonne</button>
        <small>{target ? "Les lignes en production seront conservées, avec les nouvelles colonnes vides." :
          "Milk ajoute automatiquement un identifiant, l’auteur et la date de création."}</small>
      </fieldset>
      {!target && <label className="schema-samples">
        <input type="checkbox" checked={examples} onChange={event => setExamples(event.target.checked)} />
        <span>Créer trois lignes fictives<small>Uniquement dans les aperçus. La table en ligne commencera vide.</small></span>
      </label>}
      <small>Le nouveau brouillon repart des exemples du projet. Les données en ligne restent inchangées.</small>
      <Failure error={hint || error} />
      <button className="button primary" disabled={busy}>{busy ? "Création…" : "Créer le brouillon"}</button>
    </form>
  </Dialog>;
}
