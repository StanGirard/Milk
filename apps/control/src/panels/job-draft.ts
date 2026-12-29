import { JobSchema, type DatabaseSchema, type Job } from "../../../../packages/core/src/index.js";
import { exampleRows } from "../../../../packages/core/src/schema-change.js";
import { jobIssue, schedule } from "../../../../packages/core/src/schedules.js";

export type Tables = DatabaseSchema["tables"];
export type Columns = Tables[string]["columns"];
export type Action = Job["action"];
export type Conditions = Extract<Action, { type: "update" }>["where"];
export type Values = Extract<Action, { type: "insert" }>["values"];
export const get = (form: FormData, key: string) => String(form.get(key) ?? "");
export class JobFormError extends Error {}

function scalar(form: FormData, key: string, type: Columns[string]): Conditions[string] {
  const value = get(form, key);
  if (type === "text") return value;
  if (type === "boolean") {
    if (value !== "true" && value !== "false") throw new JobFormError("Choisissez vrai ou faux.");
    return value === "true";
  }
  if (type === "number") {
    if (!value.trim() || !Number.isFinite(Number(value))) throw new JobFormError("Saisissez un nombre.");
    return Number(value);
  }
  try {
    const input: unknown = JSON.parse(value);
    if (input === null || typeof input === "string" || typeof input === "boolean" ||
        (typeof input === "number" && Number.isFinite(input))) return input;
  } catch { /* The same hint covers malformed JSON and unsupported container values. */ }
  throw new JobFormError("Dans un champ JSON, utilisez un nombre, une chaîne entre guillemets, true, false ou null.");
}

function conditions(form: FormData, id: string, columns: Columns): Conditions {
  const where: Conditions = {};
  for (const key of form.getAll(id + ":filter").map(String)) {
    if (!Object.hasOwn(columns, key) || Object.hasOwn(where, key)) {
      throw new JobFormError("Choisissez une colonne distincte pour chaque condition.");
    }
    const field = id + ":" + key;
    where[key] = form.has(field + ":empty") ? null : scalar(form, field, columns[key]);
  }
  return where;
}

function readAction(form: FormData, tables: Tables): Action {
  const table = get(form, "table");
  if (!Object.hasOwn(tables, table)) throw new JobFormError("Choisissez une table de destination.");
  const operation = get(form, "action");
  if (operation === "app_snapshot") {
    const app = get(form, "metric");
    const column = get(form, "column");
    if (!app || !column) throw new JobFormError("Choisissez un indicateur partagé et une colonne numérique.");
    return { type: operation, app, table, column };
  }
  if (operation === "stripe_balance") {
    const api = get(form, "api");
    const amountColumn = get(form, "amountColumn");
    const currencyColumn = get(form, "currencyColumn");
    if (!api || !amountColumn || !currencyColumn) throw new JobFormError("Sélectionnez un compte et les deux colonnes du relevé.");
    return { type: operation, table, api, currency: get(form, "currency").toLowerCase(), amountColumn, currencyColumn };
  }
  const values: Values = {};
  const columns = tables[table].columns;
  for (const [name, type] of Object.entries(columns)) {
    const method = get(form, "method_" + name);
    if (!method) continue;
    if (method === "value") values[name] = scalar(form, "data_" + name, type);
    else if (method === "null") values[name] = null;
    else if (method === "today" || method === "now") values[name] = { clock: method };
    else if (method === "count" || method === "sum" || method === "avg" || method === "min" || method === "max") {
      const from = get(form, "from_" + name);
      if (!Object.hasOwn(tables, from)) throw new JobFormError("Choisissez une table source pour le calcul.");
      const where = conditions(form, "aggregate:" + name, tables[from].columns);
      values[name] = { aggregate: method, from,
        ...(method !== "count" && { column: get(form, "column_" + name) }),
        ...(Object.keys(where).length && { where }) };
    }
  }
  if (!Object.keys(values).length) throw new JobFormError("Choisissez au moins une colonne à remplir.");
  if (Object.keys(values).length > 24) throw new JobFormError("Une tâche peut renseigner 24 colonnes à la fois.");
  if (operation === "insert") return { table, values, type: "insert" };
  if (operation !== "update") throw new JobFormError("Choisissez une action.");
  const where = conditions(form, "update", columns);
  if (!Object.keys(where).length) throw new JobFormError("Limitez la mise à jour aux lignes qui respectent une condition.");
  return { table, values, type: "update", where };
}

// Only reverse the exact notation written by the daily picker. Leave other
// valid cron spellings intact so a no-op edit cannot pause a running task.
export function dailyTime(cron: string) {
  const match = /^(0|[1-9]|[1-5]\d) (0|[1-9]|1\d|2[0-3]) \* \* \*$/.exec(cron);
  return match ? match[2].padStart(2, "0") + ":" + match[1].padStart(2, "0") : undefined;
}

export function jobFromForm(form: FormData, tables: Tables, current?: Job, action?: Job["action"]): Job {
  const timezone = get(form, "timezone").trim();
  let cron = get(form, "preset") || get(form, "cron");
  if (cron === "daily") {
    const time = get(form, "dailyTime");
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new JobFormError("Choisissez une heure d’exécution.");
    const [hour, minute] = time.split(":").map(Number);
    cron = minute + " " + hour + " * * *";
  }
  const result = JobSchema.safeParse({
    cron,
    // An implicit UTC must remain implicit to avoid pausing an unchanged task.
    ...(!current || current.timezone !== undefined || timezone !== "UTC" ? { timezone } : {}),
    action: action ?? (current && !form.has("action") ? current.action : readAction(form, tables)),
  });
  if (!result.success) throw new JobFormError("Vérifiez les colonnes, leurs valeurs et les conditions.");
  const problem = jobIssue(result.data, { tables });
  if (problem) throw new JobFormError(problem.startsWith("Use five") || problem.startsWith("No upcoming")
    ? "Vérifiez le fuseau et la fréquence. Utilisez cinq champs numériques, par exemple 0 8 * * 1-5."
    : "L’action est incompatible avec les tables de cette version. Vérifiez la destination et les types des colonnes.");
  return result.data;
}

// Local illustration of the next occurrence. It accepts a schema, never data, credentials or a client.
export function simulateJob(job: Job, tables: Tables, now = new Date()) {
  const date = schedule(job).nextRun(now);
  if (!date) throw new JobFormError("Cette fréquence n’a aucune prochaine échéance.");
  const { action, timezone = "UTC" } = job;
  const when = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(date);
  function matching(table: string, where: Conditions = {}) {
    return exampleRows(tables[table].columns).filter(row =>
      Object.entries(where).every(([key, value]) => row[key] === value));
  }
  const result: Conditions = {};
  if (action.type === "script") throw new JobFormError("Enregistrez le brouillon pour tester le script sur le serveur.");
  if (action.type === "api_snapshot") {
    for (const column of Object.keys(action.fields)) {
      const field = exampleRows(tables[action.table].columns)[0][column];
      result[column] = typeof field === "object" ? JSON.stringify(field) : field;
    }
  } else if (action.type === "stripe_balance") {
    result[action.amountColumn] = 12345;
    result[action.currencyColumn] = action.currency;
  } else if (action.type === "app_snapshot") {
    result[action.column] = 60;
  } else {
    for (const [key, value] of Object.entries(action.values)) {
      if (value === null || typeof value !== "object") result[key] = value;
      else if ("clock" in value) result[key] = value.clock === "now" ? date.toISOString() :
        new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
      else {
        const rows = matching(value.from, value.where);
        if (value.aggregate === "count") {
          result[key] = rows.length;
          continue;
        }
        const column = value.column!;
        const numbers = rows.map(row => Number(row[column]));
        const sum = numbers.reduce((a, b) => a + b, 0);
        result[key] = !rows.length ? 0 :
          value.aggregate === "sum" ? sum : value.aggregate === "avg" ? sum / rows.length :
            value.aggregate === "min" ? Math.min(...numbers) : Math.max(...numbers);
      }
    }
  }
  return { when, timezone, result, table: action.table, operation: action.type,
    count: action.type === "update" ? matching(action.table, action.where).length : 1 };
}
