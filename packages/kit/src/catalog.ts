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
  { name: "metric", title: "Indicateur", description: "Use latest for a dated balance in one currency. Set stale-after or freshness in minutes. Use sum for flows or count without a column. On a shared report, job selects one scheduled source and subscribes to changes.",
    example: '<milk-metric table="soldes_eur" column="centimes" label="Solde disponible" operation="latest" format="cents" freshness="90"></milk-metric>' },
  { name: "trend", title: "Courbe", description: "Use sum for daily flows or latest for daily snapshots. Set job on a shared report to match its metric. Omit period and operation for individual readings. Set stale-after in minutes.",
    example: '<milk-trend table="ventes" column="montant" label="Ventes par jour" period="30d" operation="sum" format="eur"></milk-trend>' },
  { name: "table", title: "Tableau et fiche · serveur", description: "Choose milk-table for growing tables. Search, sort and paging run on the server across all visible rows. Use columns=auto for up to 12 scalar fields or specify a list. Optional detail opens a record. Listen for milk-row to customize.",
    example: '<milk-table table="commandes" columns="produit,quantite" detail="auto" label="Commandes" page-size="10" live></milk-table>' },
  { name: "documents", title: "Documents", description: "Declare services.storage.visibility with the same scope. Upload, preview images or text and optionally select a document via milk-file. Check production activation.",
    example: '<milk-documents visibility="personal" upload selectable></milk-documents>' },
];
const usage: Record<string, string> = {
  "record-form": 'recordForm({columns:(await milk.from("dossiers").describe()).columns, row, required:["titre"]})',
  "data-table": `dataTable({
  label: "50 dernières commandes", columns: { produit: "Produit", quantite: "Quantité" },
  load: () => milk.from("commandes").select("produit,quantite")
    .order("created_at", { ascending: false }).range(0, 49)
})`,
  dashboard: `async function onConnect() {
  const results = document.querySelector("#commandes");
  results.replaceChildren();
  const { data, error } = await milk.from("commandes").aggregate(
    { volume: "count" },
    { groupBy: "jour", window: { column: "jour", from: "2026-03-01", to: "2026-03-15" } }
  );
  if (error) throw error;
  if (data.length) results.append(dashboard({
    label: "Commandes du 1er au 14 mars", metrics: { volume: "Commandes" },
    points: data.map(row => ({ date: row.group, values: { volume: row.volume } }))
  }));
  return data;
}`,
  deadlines: "deadlines(rows)", brief: "brief(rows)", triage: "triage(rows, true)",
  kanban: 'kanban({label:"Tâches",columns:{todo:"À faire",done:"Fait"},tasks,onMove})',
  "agent-chat": 'agentChat({label:"Assistant",onSend})',
  "connection-state": `connectionState({ label: "Solde en euros", async onConnect() {
  const balance = document.querySelector("#solde");
  balance.textContent = "";
  const { data, error } = await milk.from("releves").select("centimes,created_at")
    .eq("user_id", "job/matin").eq("devise", "eur")
    .order("created_at", { ascending: false }).range(0, 0);
  if (error) throw error;
  if (data.length) {
    const { centimes, created_at } = data[0];
    if (!Number.isFinite(centimes) || !Number.isFinite(Date.parse(created_at))) throw new Error();
    const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
    balance.textContent = euros.format(centimes / 100) + " · " + new Date(created_at).toLocaleString("fr-FR");
  }
  return data;
}})`,
  "media-library": 'mediaLibrary({label:"Photos",storage:milk.storage,onSelect})',
  "file-explorer": 'fileExplorer({label:"Dossiers",entries,onOpen})',
  pivot: 'pivot({label:"Volume",rowName:"Pays",columnName:"Mois",entries})',
  comparison: 'comparison({label:"Volume",points})',
};
const notes: Record<string, string> = {
  "data-table": "Local search, sort and pagination cover only the loaded rows. Show the bound in a visible heading. pageSize only changes the display. Use milk-table for all rows. Pass the SDK result through so a failed load offers retry.",
  dashboard: 'Use server aggregates for all matching rows, one point per UTC date. Provide <div id="commandes"></div> and pass onConnect to connection-state. The default 14-day view covers March 1–14. The upper bound is exclusive. Never sum balances or stock. Use milk-metric with latest for a single source.',
  "connection-state": 'Provide <output id="solde"></output> for the amount and created_at, including a real zero. Return [] for no reading, null for disconnected and throw on error to offer retry. After a confirmed write, retry only the read.',
};
export const registryRevision = createHash("sha256").update(JSON.stringify([kit.items, kit.license, connected, usage, notes])).digest("hex").slice(0, 16);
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
      import: 'import { ' + name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()) + ' } from "./milk-ui/' + name + '.js"',
      ...(notes[name] && { note: notes[name] }),
    })),
    usage: "Use the connected HTML elements with /sdk.js, no imports. For editable JS and CSS pass blocks and registryRevision to check_app, create_app or update_app, or run milk add. Import the function from a module at the frontend root. Mount elements with append(). The deadlines utility returns rows. Adapt the examples to your schema.",
  };
}
