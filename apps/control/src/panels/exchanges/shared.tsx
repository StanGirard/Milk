import type { AppExchangeCatalog, AppExport, AppImport, RevisionReview } from "../../../../../packages/core/src/index.js";
import type { DraftProps } from "../Draft.js";

export type Props = DraftProps & { catalog: AppExchangeCatalog; review: RevisionReview };
export type Offer = AppExchangeCatalog["offers"][number];
export type Access = AppExchangeCatalog["grants"][number];
export type Link = NonNullable<RevisionReview["exchanges"]>[number];

export const operations = { count: "Nombre de lignes", sum: "Somme", avg: "Moyenne", min: "Minimum", max: "Maximum" };
export function describe(operation: AppExport) {
  if (operation.type === "insert") return "Ajout dans " + operation.table + " · " + operation.fields.join(", ");
  const filters = Object.entries(operation.where ?? {}).map(([key, value]) => key + " = " + JSON.stringify(value));
  return operations[operation.aggregate] + (operation.column ? " de " + operation.column : "") + " · " + operation.table
    + (filters.length ? " · " + filters.join(", ") : "");
}

export const modes = ({ interactive, scheduled }: AppImport) =>
  interactive && scheduled ? "Application et tâches" : interactive ? "Application" : "Tâches uniquement";

export function Permissions({ type, available, interactive, scheduled, setInteractive, setScheduled }: {
  type: AppImport["type"]; available?: AppImport; interactive: boolean; scheduled: boolean;
  setInteractive(value: boolean): void; setScheduled(value: boolean): void;
}) {
  return <fieldset className="exchange-options">
    <legend>Usages autorisés</legend>
    {(!available || available.interactive) && <label>
      <input type="checkbox" checked={interactive} onChange={event => setInteractive(event.target.checked)} />
      Dans l’application
    </label>}
    {type === "metric" && (!available || available.scheduled) && <label>
      <input type="checkbox" checked={scheduled} onChange={event => setScheduled(event.target.checked)} />
      Dans les tâches planifiées
    </label>}
  </fieldset>;
}

export function AliasField({ name, setName, fixed, label }: {
  name: string; setName(name: string): void; fixed?: boolean; label: string;
}) {
  return <label>{label}
    <input required spellCheck={false} autoComplete="off" disabled={fixed} value={name}
      placeholder="total_ventes" maxLength={63} onChange={e => setName(e.target.value)}
      pattern="[a-z][a-z0-9_]{0,62}" />
    {!fixed && <small>Lettres minuscules sans accent, chiffres et tirets bas. Commencez par une lettre.</small>}
  </label>;
}

export function DraftNote({ review }: { review: RevisionReview }) {
  return <p className="exchange-source">Nouveau brouillon à partir {review.state === "draft"
    ? <>du brouillon <code>{review.revisionId.slice(0, 8)}</code></> : "de la v" + review.version}.
    Les essais repartent des exemples du projet.</p>;
}
