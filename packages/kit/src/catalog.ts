import { createHash } from "node:crypto";
import { z } from "zod";
import { readKit } from "../../../scripts/kit.mjs";

// Replaced at packaging time. Only tests and unbundled source read the checkout.
declare const __MILK_KIT__: string;
const key = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
const bundle = z.object({
  license: z.string().min(1),
  skills: z.array(z.object({
    frontmatter: z.strictObject({ name: key, description: z.string().min(1).max(1024) }),
    text: z.string().min(1),
  })).length(5),
  items: z.array(z.object({
    name: key, title: z.string(), description: z.string(), input: z.string(),
    dependencies: z.array(key), files: z.array(z.object({
      file: z.string().regex(/^[a-z][a-z0-9-]*\.(?:js|css)$/), content: z.string().min(1),
    })),
  })),
});

export const kit = bundle.parse(typeof __MILK_KIT__ === "undefined" ? readKit() : JSON.parse(__MILK_KIT__));
export const connected = [
  { name: "metric", title: "Indicateur", description: "Use latest for balances and sum for flows. Count takes no column. Optional comparison with the previous period.",
    example: '<milk-metric table="ventes" column="montant" label="Ventes" operation="sum" period="7d" compare format="eur"></milk-metric>' },
  { name: "trend", title: "Courbe", description: "Numeric observations in creation order. For daily totals choose a period and sum. For hourly snapshots use latest.",
    example: '<milk-trend table="releves" column="solde" label="Solde" period="30d" operation="latest" format="cents"></milk-trend>' },
  { name: "table", title: "Tableau et fiche", description: "Search, sort and page. Use columns=auto for up to 12 readable scalar fields or specify a list. Optional detail opens a record. Listen for milk-row to customize.",
    example: '<milk-table table="commandes" columns="produit,quantite" detail="auto" label="Commandes" page-size="10" live></milk-table>' },
  { name: "documents", title: "Documents", description: "Declare services.storage.visibility with the same scope. Upload, preview images or text and optionally select a document via milk-file. Check production activation.",
    example: '<milk-documents visibility="personal" upload selectable></milk-documents>' },
];
export const registryRevision = createHash("sha256").update(JSON.stringify([kit.items, kit.license, connected])).digest("hex").slice(0, 16);

const usage: Record<string, string> = {
  "record-form": 'recordForm({columns:(await milk.from("dossiers").describe()).columns, row, required:["titre"]})',
  "data-table": 'dataTable({label:"Commandes", columns:{produit:"Produit"}, load:()=>milk.from("commandes").select("produit")})',
  dashboard: 'dashboard({label:"Ventes",metrics:{ventes:"Ventes"},points:[{date:"2026-03-01",values:{ventes:3}}]})',
  deadlines: "deadlines(rows)", brief: "brief(rows)", triage: "triage(rows, true)",
  kanban: 'kanban({label:"Tâches",columns:{todo:"À faire",done:"Fait"},tasks,onMove})',
  "agent-chat": 'agentChat({label:"Assistant",onSend})',
  "connection-state": 'connectionState({label:"Source",onConnect})',
  "media-library": 'mediaLibrary({label:"Photos",storage:milk.storage,onSelect})',
  "file-explorer": 'fileExplorer({label:"Dossiers",entries,onOpen})',
  pivot: 'pivot({label:"Volume",rowName:"Pays",columnName:"Mois",entries})',
  comparison: 'comparison({label:"Volume",points})',
};
export class BlockError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export function selectBlocks(requested: string[], revision?: string) {
  if (revision !== undefined && revision !== registryRevision) {
    throw new BlockError("REGISTRY_CHANGED", "Refresh the Milk block catalog and review the new revision.");
  }
  const names = new Set<string>();
  function visit(name: string) {
    if (names.has(name)) return;
    const item = kit.items.find(i => i.name === name);
    if (!item && !connected.some(i => i.name === name)) {
      throw new BlockError("UNKNOWN_BLOCK", "Choose a name from list_blocks or milk blocks.");
    }
    names.add(name);
    item?.dependencies.forEach(visit);
  }
  for (const value of requested) visit(value.replace(/^@milk\//, ""));
  return { tags: connected.filter(i => names.has(i.name)), items: kit.items.filter(i => names.has(i.name)) };
}

export function listBlocks(names: string[] = []) {
  const { tags, items } = names.length ? selectBlocks(names) : { tags: connected, items: kit.items };
  return {
    registryRevision, connected: tags,
    blocks: items.map(({ name, title, description, input, dependencies, files }) => ({
      name, title, description, input, dependencies, kind: name === "deadlines" ? "utility" : "element",
      files: files.map(f => f.file), example: usage[name],
      import: 'import { ' + usage[name].split("(")[0] + ' } from "./milk-ui/' + name + '.js"',
      ...(name === "dashboard" && { note: "One point per UTC date. Totals add all days. Use milk-metric with latest for stock or balances." }),
    })),
    usage: "Use the connected HTML elements with /sdk.js, no imports. For editable JS and CSS pass blocks and registryRevision to check_app, create_app or update_app, or run milk add. Import the function from a module at the frontend root. Mount elements with append(). The deadlines utility returns rows. Adapt the examples to your schema.",
  };
}
