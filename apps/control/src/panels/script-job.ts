import {
  identifier, ScriptActionSchema, type ApiCall, type ApiSnapshot, type JobStatus, type RevisionReview, type ScriptAction,
} from "../../../../packages/core/src/index.js";
import { hasArchiveCredential } from "../../../../packages/core/src/credential.js";
import { exampleRows, SchemaChangeSchema } from "../../../../packages/core/src/schema-change.js";
import { scriptIssue } from "../../../../packages/core/src/script.js";
import { get, jobFromForm, JobFormError, type Columns, type Tables } from "./job-draft.js";
import { readRequest, type Operation } from "./api-job.js";

export type Source = ScriptAction["source"];

// Keep the request and its grants unchanged. Start with the existing
// mapping so the owner can refine just the calculation in a new draft.
export function fromSnapshot({ table, fields, api, method, input }: ApiSnapshot): ScriptAction {
  const entries = Object.entries(fields).map(([field, path]) => {
    const parts = path === "$" ? [] : path.split(".");
    const suffix = parts.map(part => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(part)
      ? "?." + part : "?.[" + JSON.stringify(part) + "]").join("");
    return "  " + field + ": data" + suffix;
  });
  return { type: "script", table, code: "return {\n" + entries.join(",\n") + "\n};",
    source: { type: "api", api, method, ...(input && { input }) } };
}

export function snapshotExample(action: ApiSnapshot, columns: Columns) {
  const [values] = exampleRows(columns);
  const data: ApiCall["input"] = {};
  for (const [field, path] of Object.entries(action.fields)) {
    if (path === "$") continue;
    const parts = path.split(".");
    const key = parts.pop()!;
    let node = data;
    for (const part of parts) {
      if (!Object.hasOwn(node, part)) node[part] = {};
      const child = node[part];
      if (!child || typeof child !== "object" || Array.isArray(child)) return "{}";
      node = child;
    }
    if (!Object.hasOwn(node, key)) node[key] = values[field];
  }
  const root = Object.entries(action.fields).find(([, path]) => path === "$");
  return JSON.stringify(!Object.keys(data).length && root ? values[root[0]] : data, null, 2);
}
export function scriptSource(form: FormData, operation?: Operation): Source {
  const kind = get(form, "kind");
  if (kind === "api") {
    if (!operation) throw new JobFormError("Choisissez une API autorisée pour les tâches.");
    return { type: "api", ...readRequest(form, operation) };
  }
  if (kind === "rows") {
    const columns = form.getAll("fields").map(String);
    if (!columns.length || columns.length > 24) throw new JobFormError("Choisissez entre une et 24 colonnes à lire.");
    return { type: "rows", table: get(form, "from"), columns, limit: Number(get(form, "maxRows")) };
  }
}

export function starter(source: Source, tables: Tables) {
  if (source?.type === "api") return {
    code: "const paid = data.items.filter(item => item.paid);\nconst total = paid.reduce((sum, item) => sum + Number(item.amount), 0);\nreturn { total };",
    example: JSON.stringify({ items: [{ amount: 25, paid: true }, { amount: 12, paid: false }, { amount: 15, paid: true }] }, null, 2),
  };
  if (source?.type === "rows") {
    const columns: Columns = Object.fromEntries(source.columns.map(name =>
      [name, name === "created_at" ? "text" : tables[source.table].columns[name]]));
    const key = source.columns.find(name => columns[name] === "number");
    const rows = exampleRows(columns).slice(0, source.limit);
    if (source.columns.includes("created_at")) rows.forEach((row, i) => { row.created_at = "2026-01-0" + (3 - i) + "T09:00:00Z"; });
    return {
      code: key ? "const total = rows.reduce((sum, row) => sum + (row." + key + " ?? 0), 0);\nreturn { total };" :
        "return { total: rows.length };",
      example: JSON.stringify(rows, null, 2),
    };
  }
  return { code: "// Jour du mois dans le fuseau de la tâche\nreturn { total: Number(today.slice(-2)) };", example: "" };
}

export function readCode(code: string) {
  if (!ScriptActionSchema.shape.code.safeParse(code).success) throw new JobFormError("Le script doit contenir entre 1 et 16 384 octets.");
  if (hasArchiveCredential("job.js", code)) throw new JobFormError("Gardez vos clés dans Variables et secrets. Le script fait partie du projet.");
  const issue = scriptIssue(code);
  if (!issue) return;
  const line = issue.match(/line (\d+)/)?.[1];
  throw new JobFormError(line ? "Syntaxe JavaScript invalide à la ligne " + line + "." :
    issue.includes("imports") ? "Utilisez du JavaScript synchrone. Les imports et les appels réseau ne sont pas disponibles." :
    "Utilisez return pour renvoyer les colonnes d’un relevé. Exemple · return { total: 42 };");
}

export function inferred(values: ApiCall["input"]): Columns {
  return Object.fromEntries(Object.entries(values).map(([field, value]) => [field, typeof value === "number" ?
    "number" : typeof value === "string" ? "text" : typeof value === "boolean" ? "boolean" : "json"]));
}

export function buildScript(form: FormData, settings: FormData, code: string, source: Source, review: RevisionReview, current?: JobStatus) {
  const name = get(settings, "name").trim();
  if (!identifier.safeParse(name).success || name === "constructor" || name === "prototype") throw new JobFormError("Choisissez un nom de tâche en minuscules.");
  const jobs = review.jobs.filter(j => j.after);
  if (!current && jobs.some(j => j.name === name)) throw new JobFormError("Ce nom de tâche existe déjà.");
  if (!current && jobs.length >= 12) throw new JobFormError("Cette version contient déjà douze tâches.");
  readCode(code);
  const tables = { ...review.schema?.tables };
  const existing = get(form, "target");
  const table = existing || get(form, "table").trim();
  const names = form.getAll("column").map(key => String(key).trim());
  const types = form.getAll("type");
  let schemaChange;
  if (!existing) {
    if (Object.hasOwn(tables, table)) throw new JobFormError("Cette table existe déjà. Sélectionnez-la ou changez de nom.");
    if (new Set(names).size !== names.length) throw new JobFormError("Choisissez des noms de colonnes distincts.");
    const parsed = SchemaChangeSchema.safeParse({ type: "createTable", visibility: "report", examples: true, table,
      columns: Object.fromEntries(names.map((key, index) => [key, types[index]])) });
    if (!parsed.success || parsed.data.type !== "createTable") throw new JobFormError("Vérifiez les noms de table et de colonnes. Les noms réservés comme id ou created_at sont exclus.");
    schemaChange = parsed.data;
    tables[table] = { visibility: "report", columns: schemaChange.columns };
  }
  const action: ScriptAction = { type: "script", code, table, ...(source && { source }) };
  const definition = jobFromForm(settings, tables, current?.definition, action);
  return { job: { name, definition }, ...(schemaChange && { schemaChange }), ...(source?.type === "api" && { api: source.api }) };
}
