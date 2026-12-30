# Milk browser SDK

Load the SDK once, first in `<head>`, in both local development and
published HTML. Milk then also records the files that fail to load. The
hosting frame supplies the app, revision and viewer. Keep credentials out
of the page.

```html
<head>
  <script src="/sdk.js"></script>
</head>
<!-- at the end of the body -->
<script type="module" src="./app.js"></script>
```

See [app services](services.md) for private files, images, S3, Resend
and scheduled writes. The owner manages provider settings in Studio. The
SDK uses the current app, revision and viewer for every call.

Use `const { environment, email, storage } = await milk.services.status()`
to show actions available to this viewer. The [status fields](services.md#check-the-active-services)
distinguish a draft from production and simulated mail from real sending.
The server checks access again when processing each request.

## Form controls

The Milk player blocks form submission before `onSubmit` or `preventDefault()` can run.
Use labelled fields and a native `<button type="button">Save</button>`.
Bind `onClick={save}` in React or `button.addEventListener("click", save)` in JavaScript.
For native validation, start `save` with `if (!form.reportValidity()) return`
(or use `input.reportValidity()` for a standalone field).
Tab to the button and press Enter or Space. For an Enter shortcut in a single-line
field, prevent the default action on keydown and call the same handler in the app.
Keep Enter in a textarea for new lines.

## Read and write rows

```js
const { milk } = window;
const notes = milk.from("notes");
const status = document.body.appendChild(document.createElement("output"));
status.textContent = "Chargement…";
try {
  const viewer = await milk.auth.getUser();
  const { data, error } = await notes
    .select("id, texte")
    .eq("user_id", viewer.id);
  status.textContent = error
    ? error.message
    : data.length
      ? data.map((row) => row.texte ?? "Sans texte").join("\n")
      : "Aucune note";
} catch (error) {
  status.textContent = error.message;
}
```

`auth.getUser()` resolves to `{ id, name, email }`. Only request the fields
you need with `select("id, texte")`, or use `select()` for all columns.
Each [app guest](services.md#guest-access) has a distinct identity. Use the
returned ID for attribution. A matching email alone does not grant access.
Chain equality filters to narrow a query. The server enforces access to rows.

### Sort, limit and expect one row

```js
const { data: recent, error } = await milk.from("notes")
  .select("id, texte").order("created_at", { ascending: false }).limit(20);
const { data: note } = await milk.from("notes").select().eq("id", id).maybeSingle();
```

| Method | Effect |
| --- | --- |
| `.eq(column, value)` | Keep rows equal to the value. `null` finds missing values. It is the only filter |
| `.order(column, { ascending })` | Sort by a column, ascending by default. Repeat it to break ties. Missing values come last |
| `.limit(count)` | Keep the first rows of a `select` in the browser |
| `.range(first, last)` | Retrieve an inclusive, zero-based server page of up to 1,000 rows |
| `.single()` | Return one object, or the error `NO_ROWS` or `MULTIPLE_ROWS` |
| `.maybeSingle()` | Return one object or `null` |
| `.select(columns)` after a write | Choose the columns returned by `insert`, `update` or `delete` |

Without `order`, the order of rows is not defined and can change after an
update. Sorting and limiting happen in the browser, after the server has
answered. A query that matches more than 1,000 rows fails with `TOO_MANY_ROWS`,
even with a limit. Plan a column to filter on, such as `mois: text` or
`archive: boolean`, for a table that grows. For pages, use `.range(0, 49)` instead of `.limit(50)`. With range,
PostgreSQL orders the result before slicing, adds id as a tie breaker
and sends only the selected fields. Server collation can differ from
browser collation. Offsets are limited to ten million.

```js
const added = await notes.insert({ texte: "À relire" });
if (added.error) throw new Error(added.error.message);
const id = added.data[0]?.id;
if (id) {
  const edited = await notes.update({ texte: "Relu" }).eq("id", id);
  if (edited.error) throw new Error(edited.error.message);
  const removed = await notes.delete().eq("id", id);
  if (removed.error) throw new Error(removed.error.message);
}
```

Queries execute on first await and reuse that result on subsequent awaits.
A write that is never awaited is never sent.
Each `eq` creates a separate query. Insert accepts one object or an array.
Update and delete require at least one equality filter. Database operations
resolve to `{ data: rows, error: null }` (including an empty array) or
`{ data: null, error: { code, message } }`.

Full rows have three generated strings, `id`, `user_id` and `created_at`.
Every declared column is present and may be null, including JSON columns.
A projection returns only the selected keys. Use `.eq("texte", null)` to
find missing text.

Pass at least one declared column per write and at least one row per batch.
On insert, omitted columns default to null. On update, omitted columns keep
their values and explicit null clears them. Never send generated fields,
even when copying an existing row.

| Column | JavaScript value |
| --- | --- |
| `text` | A string. A `Date` is saved as ISO text. For a day without time, save the value of `<input type="date">` |
| `number` | A finite number. Use `input.valueAsNumber` and check for an empty field |
| `boolean` | `true` or `false` |
| `json` | An object, a list or a scalar |

An `undefined` property counts as omitted. `NaN`, functions, files and cyclic
objects fail at once with `INVALID_VALUE` and the name of the column.

### Bring existing rows

The seed file only fills a new local database and previews. A published app
starts empty. To bring data in, ship a `.json` file or offer a `<textarea>` to
paste into, then insert the list from a button. An insert accepts up to 1,000
rows. Show what will be added before saving and disable the button while saving.

```js
const rows = await (await fetch("./stock.json")).json();
const { error } = await milk.from("articles").insert(rows);
```

### Errors

`data` is null whenever `error` is set. Show a short message with a retry
button and keep what the person typed. The browser console adds a `[milk]` hint
for errors caused by the code.

| Code | Usual cause |
| --- | --- |
| `NOT_EMBEDDED` | The page was opened directly. Use the `url` returned by `milk dev` |
| `NO_DATABASE`, `INVALID_DATA` | A table or column is missing from the schema, or a value has another type. With TypeScript, `milk types` lets the compiler report it |
| `INVALID_VALUE`, `INVALID_FILTER`, `INVALID_QUERY` | The value or the chain is wrong. Nothing was sent |
| `FILTER_REQUIRED` | Add `.eq()` to an update or a delete |
| `TOO_MANY_ROWS`, `QUERY_TOO_LARGE` | Narrow the query or split the batch |
| `FORBIDDEN` | The account no longer has access |
| `TIMEOUT`, `DISCONNECTED`, `BUSY` | Offer to retry. After a write, read the row again first |

The SDK reports uncaught errors, unhandled rejections, missing files and
blocked requests to Milk, and the server adds the queries it refuses. Read
them per revision with [`milk status --json`](cli.md), under `problems`.

## Connected components

Load `/sdk.js` once. The four custom elements work with hand-written HTML,
a bundled site or the optional [React 19 adapters](cli.md#vite-and-react).
Each reads through the same viewer and revision as the surrounding app.
One live watch per table feeds every visible component that requested it.

```html
<milk-metric table="orders" label="Total" column="amount" operation="sum"
             period="7d" compare format="eur" freshness="180" live></milk-metric>
<milk-trend table="orders" label="Daily sales" column="amount" operation="sum"
            period="30d" format="eur" live></milk-trend>
<milk-table table="orders" columns="label,amount" labels="Order|Amount"
            page-size="10" detail="auto" live></milk-table>
<milk-documents visibility="personal" upload selectable></milk-documents>
```

- A metric takes `latest`, `sum`, `avg`, `min` or `max` with a numeric column.
  `count` takes no column. `period` covers the last `7d`, `30d` or `90d` by UTC
  creation date including today. `compare` uses the previous period or,
  for an unbounded `latest`, the previous reading. The underlying SQL sees
  the full scoped table even if the app displays a single page.
- A trend with `period` reads daily values. The default operation is
  `latest`. Use `sum` for daily flows. Missing days leave gaps. For the
  most recent individual observations omit `period` and `operation`.
- `await milk.from("orders").describe()` returns `{visibility, columns}`,
  even without rows. It excludes generated fields and applies the viewer's
  access to the selected revision. A table with `columns="auto"` uses up to
  12 readable scalar model fields in name order. Select explicit field names
  to fix their order. `labels` separates the corresponding headings with `|`.
  Page size ranges from 1 to 50. Sorting and literal search run on the server.
  `detail` takes `auto` or a comma-separated field list. For a custom page,
  pass `row-action="Open"` and handle `milk-row`. Its `detail` contains
  `{table,id,row}` with only the projected fields in `row`. Call `preventDefault()`
  to suppress the built-in detail. See the [Dossiers source](../examples/dossiers/web/app.js).
- For documents declare `services.storage.visibility` in the manifest.
  The element defaults to personal and disables imports on a mismatch.
  `upload` enables a file picker, `selectable` adds a button to choose a file.
  `milk-upload` and `milk-file` carry file metadata (`id,name,size,type,createdAt`).
  Keep only the references needed in a row of the same visibility.
  Image and text previews stay inside the sandbox. Files are limited to 5 MiB.
  The app owner activates managed storage or S3 for live use.

Use `slot="actions"` on a button inside a block to place it in the header.
All blocks inherit the app's typography. Customize `--milk-surface`, `--milk-text`,
`--milk-muted`, `--milk-accent`, `--milk-border`, `--milk-space`, `--milk-radius`,
`--milk-control-radius`, `--milk-size`, `--milk-plot-height` and `--milk-table-height`.
Style the exposed parts with selectors such as `milk-table::part(primary)`,
`milk-table::part(column-amount)` or `milk-metric::part(value)`. Keep keyboard
focus, missing data and error messages visible.

## Read one source from a shared report

Use the same job name on the headline and its history. For an hourly
collection, `stale-after="90"` allows 30 minutes for the next run to finish.

```html
<milk-metric table="history" job="sync_stats" column="visitors" label="Visitors"
             operation="latest" compare stale-after="90"></milk-metric>
<milk-trend table="history" job="sync_stats" column="visitors" label="Last 24 readings"
            points="24" stale-after="90"></milk-trend>
```

On a `report` table, `job="sync_stats"` selects only rows written by
`job/sync_stats`. Milk applies this filter before finding the latest non-null
value, comparing, limiting points or aggregating by UTC day. Omitting `job`
includes all visible sources. An empty source shows a dash and an explanation.
A measured zero shows 0. A failed read clears the values and shows an error.
Drafts only read their own data. Ordinary preview seed rows have no job
identity, so a job-filtered preview can be empty.

Job-bound components share a live watch by default. Set `live="false"` for
manual refresh. The displayed date is the observation's `created_at`, or the
latest contributing timestamp for an aggregate. Both components mark the
displayed observation as old after `stale-after` minutes, even on an idle
page. Use a positive whole number. The existing `freshness` spelling works
with the same units. A recent observation can come from a manual run and
doesn't establish whether the schedule is active.

In React 19, import `MilkMetric` and `MilkTrend` from `@milk/vite/react`.
Pass the same `job` and a numeric `staleAfter={90}`. Use `live={false}`
to disable the automatic subscription. Use either `staleAfter` or the
older `freshness` prop on a component.

## Show a trend

The browser SDK registers `<milk-trend>` for plain HTML and compiled apps.
The Studio's visual editor uses the same component. Load /sdk.js once as
shown above, then place the element in the page.

```html
<milk-trend table="releves" column="total" label="Ventes"
            format="cents" points="30" tone="blue"></milk-trend>
```

Choose a numeric column. Each instance reads only that field and
`created_at`, within the viewer's access, when near the viewport. It requests
the latest 2–90 rows (30 by default), skips nulls, and plots consecutive
values in creation order, equally spaced. This is a sequence of readings.
For one reading per UTC day use the period option above.
Use **Actualiser** to request a new page. One value is enough for the
headline. Two values also show a line. The expandable table lists dates
in the viewer's time zone, newest first.

- `format` accepts `number` (default), `eur`, `cents` or `percent`. Cents 720
  displays as 7,20 €. Percent 12 displays as 12 %. Storage stays unchanged.
- `tone` accepts `blue` (default), `purple`, `green` or `orange`.
- `label` accepts up to 80 characters and defaults to the column name.
- Milk checks static bindings during review. A misspelled field or
  incompatible type produces `INVALID_TREND` with the HTML file and line.

## Live summaries and counters

```js
const sales = milk.from("orders");
const stop = sales.subscribe(async () => {
  const { data, error } = await sales.aggregate({
    orders: "count", revenue: { op: "sum", column: "amount" },
  }, {
    groupBy: "day", window: { column: "day", from: "2026-01-01", to: "2026-02-01" },
  }).eq("paid", true);
  if (error) return showError(error);
  draw(data.map(row => ({ day: row.group, value: row.revenue })));
}, showError);
// Call stop() when this view is removed.
```

A subscription refreshes immediately and on changes. Milk holds each request
for up to 18 seconds, with a single batched check for changes from other
replicas and scheduled jobs. A long-poll expiry also refreshes the data
to reconcile missed notifications. Calling stop releases an in-flight watch.
No row contents are broadcast. Personal tables
only signal their own viewer. A subscription pauses in a hidden document
and coalesces changes while refresh is busy. Treat signals as hints. Keep
a manual refresh action for reconnects. Limit subscriptions to the active
view (32 concurrent watches per actor per server). Anonymous visitors share
a separate limit of 32 active watches per public app on each server. When
that limit is reached, the SDK still runs the first read and refreshes
every 15 seconds until it can subscribe again. All reads are checked
against the current public columns.

Summaries accept up to 16 metric names, 24 equality filters and 1,000 groups.
Use `count` for row count or choose `sum`, `avg`, `min` or `max` on a numeric
column. Empty aggregates give zero. Without groupBy, use `.single()` to read
the one summary row. With groupBy each result includes `group`. The optional
window accepts a numeric column, text (e.g. ISO days) or created_at, from
the inclusive lower bound to the exclusive upper bound.

```js
const { data, error } = await milk.from("stock")
  .increment("quantity", -1, { id: item.id, min: 0 })
  .select("id, quantity").maybeSingle();
```

The counter changes atomically, starting at zero for a null value.
Use min and max to bound the new value. The call returns no row if the row
is invisible, missing, or would go out of bounds. Use the same error handling
as for a regular update. Never blindly replay a write after a network error.

To record a movement with the adjustment, pass one row in `append`.

```js
const { data, error } = await milk.from("items")
  .increment("quantity", -1, {
    id: item.id, min: 0,
    append: { table: "movements", values: { item: item.id, change: -1 } },
  })
  .select("quantity").maybeSingle();
```

The counter and the row commit together. The same insert rules apply to the
destination table, including visibility and generated fields. An insert error
undoes the adjustment. With `append`, a change of zero also returns no row
and creates no movement. On success subscribers to both tables are notified.
Only the adjusted row is returned. Keep the receipt if a later read fails.

## What a page cannot do

The app runs in a sandboxed frame without an origin of its own. It loads only
its own files, through relative URLs. `milk deploy --dry-run` reports most of
the following uses with a file and line.

| Blocked | Effect | Alternative |
| --- | --- | --- |
| CDN scripts, remote fonts, images and `fetch` | Request refused | Bundle the package, copy the file, or declare a [connection](connections.md) |
| `localStorage`, `sessionStorage`, IndexedDB, cookies | Exception | Memory, or a personal table |
| `alert`, `confirm`, `prompt`, `print` | Nothing. `confirm` returns `false` | A message or a `<dialog>` in the page |
| Links to another page or site, `mailto:`, `location.reload()` | The app closes | Views in one page, `#anchors`, or an address to copy |
| New tabs and windows | Nothing | An address to copy |
| Downloads, `blob:` URLs, workers | Nothing or an exception | A `<textarea>` to copy, `data:` images |
| `navigator.clipboard` | Exception | Select the text, then `document.execCommand("copy")` in the click |
| `.pdf` and other document files | 404 | HTML, or an image of the page |
| Files and lazy modules requested over five minutes after the page opened | 404 | Load them at the start |

`location.hash`, `history.pushState`, `<dialog>`, `fetch("./file.json")`,
inline scripts and inline styles work. `<form method="dialog">` counts as a
submission, so close a dialog with `dialog.close()`.

## Call a tool

The app declares an alias, connector version and allowed tools in
`milk.yaml`. For example, `examples/point-du-matin` uses this grant.

```yaml
connections:
  crispy:
    connector: crispy@1
    identity: viewer
    allow: [crispy_find_tenders]
```

Each viewer connects their own Crispy account in Milk's **Connexions**
page. Disconnecting removes that viewer's binding for this version.
The alias stays in the generated module. Calls without a working binding
can reject with `DISCONNECTED`. Reconnect in Milk and retry. Never collect
credentials in the app.

Run this example in `app.js` after loading the SDK. It labels synthetic
local and preview results. Set `synthetic` to false for live use.

```js
const synthetic = true;
const output = document.body.appendChild(document.createElement("output"));
const label = synthetic ? "Données simulées · " : "";
output.textContent = label + "Chargement…";
try {
  const { tenders } = await window.milk.connections.crispy.crispy_find_tenders({
    deadline_within_days: 7,
  });
  output.textContent = label + (tenders.length
    ? tenders.map(t => t.title ?? t.opportunityId).join(" · ")
    : "Aucun appel d’offres");
} catch (error) {
  output.textContent = label + (error.code === "DISCONNECTED"
    ? "Vérifiez Crispy dans Connexions, puis rechargez la page."
    : "Recherche indisponible.");
}
```

Auth and tool failures reject with an Error carrying a stable `code`.
Crispy requires `deadline_within_days` as its only argument field. The
server checks the numeric range from 1 through 7. A successful response
contains a numeric `count` and a `tenders` array. Each tender has a string
`opportunityId`, nullable strings `externalId`, `title`, `buyer` and
`deadline`, and a nullable number `daysLeft`.

For an empty synthetic result, commit this optional `milk/fixtures.json`
as UTF-8 JSON (at most 256 KiB).

```json
{"crispy":{"crispy_find_tenders":{"count":0,"tenders":[]}}}
```

Hosted previews require an owner or editor, a current base and a
never-activated revision. The server checks the exact stored source,
grant and schema before returning a fixture. A denied preview returns
`PREVIEW_DENIED` without looking up a binding or calling the provider.
Production ignores fixtures.

## Use an operation from another Milk app

Choose **Studio → Échanges → Recevoir** or run `milk exchanges --json`.
Import an offered definition under a local alias in `services.imports`.
Use `milk types` to regenerate the client. A scheduled-only alias will have
no browser overload. A metric returns a number. For an insert, reuse the
same submission identifier only when retrying the same user action.

```js
const { value, simulated } = await milk.apps.call("sales");
const send = (order, requestId) =>
  milk.apps.call("submit", order, { idempotencyKey: requestId });
```

Set `$apps` in `milk/fixtures.json` to a map of aliases to `{value: 42}` or
`{id: "demo"}`. Always label simulated values. A revoked operation fails
with `APP_NOT_CONNECTED`. Ask the owner for a new grant and update the
import in a new draft. See [the full example](echanges.md).

## Generate a typed app module

Run `milk types` from the app root after editing the schema or connections
and before building. It writes `milk/client.ts`. Load `/sdk.js` first.
The generated module reads `window.milk` at evaluation and imports no
runtime dependencies. With the Point du matin schema and grant above,
use this TypeScript in a module beside the `milk/` directory.

```ts
import { milk, type Row } from "./milk/client.js";

type Note = Row<"notes">;
const result = await milk.from("notes").select("id, body").eq("tender", null);
if (result.error) {
  console.error(result.error.message);
} else {
  for (const note of result.data) console.log(note.id, note.body ?? "Sans texte");
}
```

The CLI passes validated tables and manifest connections directly.

```ts
import { generateClient } from "../../sdk/src/generate.js";

const source = generateClient(schema?.tables, manifest.connections);
```

The generator checks table and column names, projections, equality
values and writes. It uses each alias's `connector` and `allow` to type
only the granted tools. Only `crispy_find_tenders` on `crispy@1` gets
the signature above, under any alias. Other tools and allow lists without
connector metadata accept an optional JSON object (default `{}`) and
return `Promise<unknown>`. Validate those results before use. The alias
and tool namespaces reserve `then` for promise handling.

## Frame integration

Bundle the side-effecting entry as an IIFE. No global name flag is required.

```sh
esbuild packages/sdk/src/index.ts --bundle --platform=browser --format=iife --outfile=dist/sdk.js
```

The SDK posts `{type:"milk:ready",v:1}` to its parent with target `"*"`
immediately and every 500 ms until connected. The parent must verify
`event.source === iframe.contentWindow` before transferring one end of
a new MessageChannel with `{type:"milk:connect",v:1}`. The child accepts
exactly one port from its parent once. Only handshake messages use the
window channel.

The bound port carries `{id,op,args}` with a string ID. Each response
must be `{id,ok:true,data}` or `{id,ok:false,error:{code,message}}`.

| Operation          | Arguments                                  | Success       |
| ------------------ | ------------------------------------------ | ------------- |
| `auth.user`        | `{}`                                       | Viewer        |
| `db.query`         | `{table,action,columns?,values?,filters?}` | Array of rows |
| `connections.call` | `{alias,tool,input}`                       | JSON          |

Actions are `select`, `insert`, `update` and `delete`. Filters are an array
of `{column,value}` pairs. The SDK ignores unknown IDs. A malformed reply
with a matching ID fails with `INVALID_RESPONSE`. The default limit of 128
requests includes calls waiting for the handshake. Further calls fail with
`BUSY`. The 30-second deadline includes connection time. Expired queued
calls are discarded even if the browser delays timer callbacks. Queued
requests snapshot their arguments when submitted. A clone or post failure
returns `SEND_FAILED`. After `TIMEOUT` on a sent write, check its outcome
before retrying.

For an orderly shutdown, the parent sends `{type:"milk:disconnect",v:1}`
on the bound port before closing it. This control message fails pending
and future calls with `DISCONNECTED`. A silent crash can leave the browser
without a close notification. In that case calls time out with `TIMEOUT`.

To inject a port directly from a module in `packages/sdk/src/`, use the
client and transport modules without running the browser entry.

```ts
import { createClient, type MilkClient } from "./client.js";
import { createPortTransport, type Transport, MilkError } from "./transport.js";

const transport = createPortTransport();
transport.bind(port);
const client: MilkClient = createClient(transport);
// Call transport.close() on teardown.
```

A custom `Transport` resolves requests to the success payload and rejects
failures with `MilkError`.

## Verification

Run `tsx --test packages/sdk/test/*.test.ts` for the MessageChannel, bundle
and compiler tests. After building, run `node packages/sdk/test/browser.mjs`
with Playwright's Chromium installed, or pass a Chromium executable path
as the first argument. The browser test serves only the fixture and bundle
over loopback HTTP on a temporary port and exercises an opaque sandboxed
iframe, including explicit port shutdown.
