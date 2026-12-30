---
name: milk-data
description: Define Milk tables in code, evolve a deployed schema, build live tables, filters and record pages, aggregate metrics or create safe database and API schedules.
---

# Bind a page to the Milk data model

Use `get_app` with the requested revision. Check `review.schema` and the manifest path before editing. `read_data` reads user data, so only request needed rows. Preserve the visibility of existing tables.

Use one model per project. For a new project point `services.database.schema` to `milk/schema.js` or `milk/schema.ts`. Keep the module outside the published frontend. Export a literal object. TS may append `as const`. No imports, spreads, expressions, functions or duplicate keys. Existing YAML and JSON schemas remain valid.

```js
export default {
  tables: {
    dossiers: { visibility: "personal", columns: {
      titre: "text", montant: "number", termine: "boolean", fichier: "text"
    } }
  }
}
```

Use lowercase identifiers with underscores. Types are `number`, `text`, `boolean` and `json`. Treat new fields as nullable. Milk provides `id`, `user_id` and `created_at`. Personal rows belong to the current account, team rows are shared, report rows are written by jobs. Keep private attachment IDs in personal rows. Use a separate synthetic `milk/seed.json` referenced by `services.database.seed` for previews.

## Evolve and read

1. Edit the model. Use `check_app` with `basedOn` and the exact proposed edits or `milk check --connected --json`. Inspect `migration` and its `version`. Offline checks cannot compare with production. Resolve conflicts before creating the draft. Removing a field, renaming it, changing its type or changing visibility needs a separate data plan. Avoid disabling a database by accident.
2. Run `milk types` locally to refresh `milk/client.ts`. Use the typed client in TS. Save a draft and exercise it with synthetic data. Milk rechecks additions when activating the release. A rollback hides later fields while preserving their data.
3. For dynamic lists use `<milk-table table="dossiers" columns="auto" detail="auto" live></milk-table>`. Auto lists up to 12 visible scalar columns. Use explicit comma-separated columns for a designed order. `await milk.from("dossiers").describe()` returns the visible field types even on an empty table. Changing view attributes never migrates the database.
4. For a custom page set `row-action="Consulter"`. Listen for `milk-row` and use `event.detail.id` and `event.detail.row`. Call `preventDefault()` to override a built-in detail. Read `await milk.from("dossiers").select("titre,montant").eq("id", id).maybeSingle()`. Handle `error`, absent `data`, stale responses, back navigation and focus. Writes need a filter for update and delete. Inspect `error` on each query.

## Editable record page

For a personal table use the `dossiers` starter or add `record-form`. The block renders a fieldset and never writes by itself. Import beside `web/index.html` or in a module in `src/`. In a compiled project also import `./milk-ui/record-form.css`. Keep file metadata, read-only and app-managed fields in `omit`. Check the user and disable editing for a public view or a report.

```js
import { recordForm } from "./milk-ui/record-form.js"
const table = milk.from("dossiers")
const { columns } = await table.describe()
const fields = recordForm({ columns, row, required: ["titre"], omit: ["piece"] })
container.replaceChildren(fields)
save.onclick = async () => {
  const values = fields.changes()
  if (!values || !Object.keys(values).length) return
  const { error } = await table.update(values).eq("id", row.id).select("id").single()
  if (error) return showFailure()
  await reopen(row.id)
}
```

Read one row by ID before mounting the form. Define the UI callbacks, disable repeated clicks while saving and retain input on failure. Use `insert` when creating a record. If `migration.restore` appears, an earlier release used the proposed names. Tell the owner those fields may contain data.

## Correct totals

For a stock movement use `await milk.from("stock").increment("quantity", -1, { id, min: 0, append: { table: "movements", values: { item: id, change: -1 } } }).maybeSingle()`. Adapt both tables and the movement fields to the schema. The change and the movement commit together. Handle a bound failure and reread after an uncertain result before allowing another withdrawal.

Use `latest` for snapshots and balances, `sum` for flows, `avg`, `min` or `max` for numeric readings. `milk-metric` also supports `operation="count"` without a column. `period` is `7d`, `30d` or `90d` using UTC creation dates through today, including the partial day. `compare` uses the previous period or the previous reading for unbounded latest. `freshness` is minutes since a record was created. Daily charts leave gaps. Without a period, omit operation and use 2–90 points. Formats are `number`, `eur`, `cents` and `percent`. Percent inputs are percentage points.

For business dates use explicit ranges and `aggregate`. Page large lists with `order` and inclusive `range`. Never total one page. Live subscriptions call refresh initially and after changes. Keep and invoke the returned unsubscribe function.

For scheduled snapshots read `read_guide` and `list_integrations`. Match the method, input and response mapping. Use a report table. Check job tests and recent runs separately. Publishing and enabling the schedule are separate steps. Never retry a write with unknown outcome.

## Diagnose a failed snapshot

Use `milk jobs <slug> --json`. For `JOB_FIELDS`, inspect `detail.path`, `column`, `expected` and `actual`. The optional `excerpt` lists only mapped paths, types and counts. Look for an empty list or a missing parent before changing the schema.

For `JOB_SIZE` compare `size.bytes` with `size.limit` (65,536 bytes per report). Replace `$` with selected fields or a `script` using the approved API source. For example, with a complete synthetic page and a numeric `factures` column, use the following script.

```js
if (data.has_more !== false || !Array.isArray(data.items)) throw Error()
return { factures: data.items.length }
```

For a provider response or script input that exceeds its separate limit, filter upstream. A script runs after the API request and cannot change transport headers, access credentials or fetch more pages.
