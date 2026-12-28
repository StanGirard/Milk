import assert from "node:assert/strict";
import { test } from "node:test";
import { dailyTime, jobFromForm, JobFormError, simulateJob, type Tables } from "../../apps/control/src/panels/job-draft.js";
import type { Job } from "../../packages/core/src/index.js";

const tables: Tables = {
  commandes: { visibility: "team", columns: {
    ttc: "number", payee: "boolean", produit: "json", ville: "text", livraison: "text", note: "text",
  } },
  releves: { visibility: "report", columns: {
    total: "number", volume: "number", moyenne: "number", bas: "number", haut: "number", vide: "number",
    jour: "text", heure: "text", devise: "text",
  } },
  notes: { visibility: "personal", columns: { prix: "number" } },
};
function form(values: Record<string, string | string[]>) {
  const data = new FormData();
  for (const [key, value] of Object.entries({ timezone: "Europe/Paris", cron: "15 0 * * *", ...values })) {
    for (const entry of [value].flat()) data.append(key, entry);
  }
  return data;
}

const now = new Date("2025-03-30T21:59:00Z");
test("the job form simulates clocks and all aggregates locally for the next run in the selected timezone", () => {
  const job = jobFromForm(form({
    table: "releves", action: "insert",
    method_total: "sum", from_total: "commandes", column_total: "ttc",
    "aggregate:total:filter": "payee", "aggregate:total:payee": "true",
    method_volume: "count", from_volume: "commandes",
    "aggregate:volume:filter": ["payee", "ttc"], "aggregate:volume:payee": "false", "aggregate:volume:ttc": "20",
    method_moyenne: "avg", from_moyenne: "commandes", column_moyenne: "ttc",
    method_bas: "min", from_bas: "commandes", column_bas: "ttc",
    method_haut: "max", from_haut: "commandes", column_haut: "ttc",
    method_vide: "avg", from_vide: "commandes", column_vide: "ttc",
    "aggregate:vide:filter": "ville", "aggregate:vide:ville": "Tours",
    method_jour: "today", method_heure: "now",
  }), tables);
  assert.equal(job.action.type, "insert");
  assert.deepEqual(job.action.values.volume, { aggregate: "count", from: "commandes", where: { payee: false, ttc: 20 } });
  assert.deepEqual(simulateJob(job, tables, now).result, {
    total: 40, volume: 1, moyenne: 20, bas: 10, haut: 30, vide: 0,
    jour: "2025-03-31", heure: "2025-03-30T22:15:00.000Z",
  });
});

test("filtered edits retain false, zero, null, JSON scalars, empty and multi-line text", () => {
  const job = jobFromForm(form({
    action: "update", table: "commandes",
    "update:filter": ["payee", "ville"], "update:payee": "true", "update:ville": "Exemple 3",
    method_ttc: "value", data_ttc: "0", method_payee: "value", data_payee: "false",
    method_produit: "value", data_produit: '"nouveau"', method_ville: "null",
    method_livraison: "value", data_livraison: "", method_note: "value", data_note: "  deux\nlignes ",
  }), tables);
  assert.equal(job.action.type, "update");
  assert.deepEqual(job.action.where, { payee: true, ville: "Exemple 3" });
  assert.deepEqual(job.action.values, {
    ttc: 0, payee: false, produit: "nouveau", ville: null, livraison: "", note: "  deux\nlignes ",
  });
  assert.equal(simulateJob(job, tables, now).count, 1);
  const filtered = jobFromForm(form({ action: "update", table: "commandes",
    "update:filter": "ville", "update:ville:empty": "on", method_payee: "value", data_payee: "true",
  }), tables);
  assert.equal(filtered.action.type, "update");
  assert.deepEqual(filtered.action.where, { ville: null });
  assert.equal(simulateJob(filtered, tables, now).count, 0);
});

test("schedule-only edits keep implicit UTC and existing actions, even when an external source is unavailable", () => {
  const jobs: Job[] = [
    { cron: "30 7 * * 1-5", action: { type: "app_snapshot", app: "chiffre", table: "releves", column: "total" } },
    { cron: "30 7 * * 1-5", action: { type: "stripe_balance", api: "compte", table: "releves",
      currency: "eur", amountColumn: "total", currencyColumn: "devise" } },
    { cron: "30 7 * * 1-5", action: { type: "update", table: "commandes", where: { payee: false, note: null },
      values: { note: "À traiter", produit: true, livraison: { clock: "today" } } } },
  ];
  for (const entry of jobs) {
    const set = form({ timezone: "UTC", cron: entry.cron });
    assert.deepEqual(jobFromForm(set, tables, entry), entry);
    set.set("preset", "0 9 * * 1");
    assert.deepEqual(jobFromForm(set, tables, entry), { ...entry, cron: "0 9 * * 1" });
  }
  const metric = jobFromForm(form({ action: "app_snapshot", metric: "recettes", table: "releves", column: "moyenne" }), tables, jobs[0]);
  assert.deepEqual(metric.action, { type: "app_snapshot", app: "recettes", table: "releves", column: "moyenne" });
  assert.deepEqual(simulateJob(metric, tables, now).result, { moyenne: 60 });
  const stripe = jobFromForm(form({ action: "stripe_balance", api: "compte", table: "releves",
    currency: "USD", amountColumn: "total", currencyColumn: "devise" }), tables, jobs[1]);
  assert.deepEqual(simulateJob(stripe, tables, now).result, { total: 12345, devise: "usd" });
});

test("the editor rejects invalid schedules, ambiguous filters, unsupported values and incompatible access", () => {
  const insert = { action: "insert", table: "commandes", method_payee: "value", data_payee: "true" };
  const invalid: Record<string, string | string[]>[] = [
    { ...insert, timezone: "Nowhere" }, { ...insert, cron: "0 *" }, { ...insert, table: "absente" },
    { ...insert, action: "update" }, { ...insert, action: "update", "update:filter": ["note", "note"] },
    { ...insert, method_ttc: "value", data_ttc: "Infinity" }, { ...insert, data_payee: "" },
    { ...insert, method_produit: "value", data_produit: '{"nom":"fictif"}' }, { ...insert, method_payee: "" },
    { ...insert, method_ttc: "sum", from_ttc: "notes", column_ttc: "prix" },
    { ...insert, method_ttc: "count", from_ttc: "releves" },
    { action: "app_snapshot", table: "releves", column: "jour", metric: "recettes" },
    { action: "app_snapshot", table: "commandes", column: "ttc", metric: "recettes" },
    { action: "app_snapshot", table: "releves", column: "total", metric: "" },
    { action: "update", table: "releves", method_jour: "today", "update:filter": "jour", "update:jour": "Lundi" },
  ];
  for (const input of invalid) assert.throws(() => jobFromForm(form(input), tables), JobFormError, JSON.stringify(input));
});


test("a daily picker creates an exact local cron and rejects malformed clock values", () => {
  const daily = (dailyTime: string) => jobFromForm(form({
    table: "releves", action: "app_snapshot", metric: "ventes", column: "total", preset: "daily", dailyTime,
  }), tables);
  assert.equal(daily("00:00").cron, "0 0 * * *");
  assert.equal(daily("07:05").cron, "5 7 * * *");
  assert.equal(daily("23:59").timezone, "Europe/Paris");
  for (const time of ["00:00", "07:05", "10:12", "20:20", "23:59"]) assert.equal(dailyTime(daily(time).cron), time);
  for (const cron of ["0 9 * * 1", "*/15 * * * *", "05 07 * * *", "0 24 * * *", "60 12 * * *"]) {
    assert.equal(dailyTime(cron), undefined);
  }
  for (const invalid of ["7:00", "", "24:00", "12:60", "00:00:00"]) assert.throws(() => daily(invalid), JobFormError);
});
