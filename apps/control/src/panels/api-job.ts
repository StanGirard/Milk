import {
  ApiCallSchema, ApiSnapshotSchema, identifier, type ApiCall, type ApiSnapshot,
  type AppConfig, type JobStatus, type RevisionReview,
} from "../../../../packages/core/src/index.js";
import { inspectSnapshot, snapshotIssue } from "../../../../packages/core/src/api-snapshot.js";
import { jsonValue } from "../../../../packages/core/src/records.js";
import { SchemaChangeSchema } from "../../../../packages/core/src/schema-change.js";
import { describeResult } from "./job-results.js";
import { get, jobFromForm, JobFormError, type Tables } from "./job-draft.js";

export type Operation = AppConfig["actions"][number];
export type Request = Pick<ApiSnapshot, "api" | "method" | "input">;
type Table = Tables[string];

function json(form: FormData, key: string) {
  try {
    return jsonValue.parse(JSON.parse(get(form, key).trim() || "{}"));
  } catch {
    throw new JobFormError("JSON invalide. Vérifiez les guillemets, les virgules et les accolades.");
  }
}

export function readRequest(form: FormData, operation: Operation): Request {
  const { name: api, method, dynamic } = operation;
  if (!operation.enabled || !operation.execution || (method !== "GET" && method !== "POST")) {
    throw new JobFormError("Autorisez les tâches dans les réglages de la connexion.");
  }
  const input = dynamic ? {
    path: get(form, "path").trim(),
    ...(get(form, "query").trim() && { query: json(form, "query") }),
    ...(method === "POST" && get(form, "body").trim() && { body: json(form, "body") }),
  } : json(form, "input");
  const parsed = ApiCallSchema.safeParse({ name: api, method, input });
  if (!parsed.success) throw new JobFormError("Utilisez un objet JSON de moins de 32 Ko pour les paramètres.");
  const problem = snapshotIssue({ method, api, input: parsed.data.input }, operation);
  if (problem) {
    if (problem.includes("credentials")) throw new JobFormError("Placez vos clés dans Variables et secrets. Les paramètres font partie du projet.");
    if (problem.includes("path")) throw new JobFormError("Utilisez un chemin comme /v1/commandes et placez les paramètres dans le champ suivant.");
    throw new JobFormError("Vérifiez les paramètres de l’action, les objets JSON et les dates automatiques.");
  }
  return { api, method, ...(Object.keys(parsed.data.input).length && { input: parsed.data.input }) };
}

export function readMapping(form: FormData, request: Request, tables: Tables) {
  const existing = get(form, "target");
  const table = existing || get(form, "table").trim();
  const names = form.getAll("column").map(name => String(name).trim());
  const paths = form.getAll("source").map(String);
  if (new Set(names).size !== names.length) throw new JobFormError("Choisissez une colonne distincte pour chaque valeur.");
  const fields = Object.fromEntries(names.map((name, i) => [name, paths[i].trim()]));
  const types = form.getAll("type");
  const change = SchemaChangeSchema.safeParse({
    type: "createTable", visibility: "report", table, examples: true,
    columns: Object.fromEntries(names.map((name, i) => [name, types[i]])),
  });
  const schemaChange = existing ? undefined : change.data;
  if (!existing && !schemaChange) throw new JobFormError("Choisissez des noms de table et de colonnes en minuscules, sans espace ni mot réservé.");
  if (!existing && Object.hasOwn(tables, table)) throw new JobFormError("Ce nom de table existe déjà. Choisissez un autre nom ou sélectionnez la table existante.");
  const target: Table = schemaChange ? { visibility: "report", columns: schemaChange.columns } : tables[table];
  if (target?.visibility !== "report" || names.some(name => !Object.hasOwn(target.columns, name))) {
    throw new JobFormError("Choisissez des colonnes de la table de relevés.");
  }
  const parsed = ApiSnapshotSchema.safeParse({ type: "api_snapshot", ...request, table, fields });
  if (!parsed.success) throw new JobFormError("Indiquez les chemins JSON avec des points, par exemple data.stats.0.visites.");
  let example;
  if (get(form, "example").trim()) {
    const result = inspectSnapshot(fields, target.columns, json(form, "example"));
    if ("error" in result) throw new JobFormError("Cet exemple ne correspond pas à toutes les colonnes. " +
      (result.detail ? "Vérifiez chaque chemin et son type, en particulier " + result.detail.path + " → " + result.detail.column + "." :
        describeResult({ ok: false, error: result.error })));
    example = result.values;
  }
  return { action: parsed.data, schemaChange, tables: { ...tables, [table]: target }, example };
}

export type Mapping = ReturnType<typeof readMapping>;

export function syncJob(form: FormData, mapping: Mapping, review: RevisionReview, current?: JobStatus) {
  const name = get(form, "name").trim();
  const jobs = review.jobs.filter(job => job.after);
  if (!identifier.safeParse(name).success || name === "constructor" || name === "prototype") {
    throw new JobFormError("Choisissez un nom de tâche en minuscules commençant par une lettre.");
  }
  if (!current && jobs.some(job => job.name === name)) throw new JobFormError("Ce nom de tâche existe déjà. Choisissez un autre nom.");
  if (!current && jobs.length >= 12) throw new JobFormError("Cette version contient déjà douze tâches.");
  return { name, definition: jobFromForm(form, mapping.tables, current?.definition, mapping.action) };
}
