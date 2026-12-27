# Milk browser SDK

Load the SDK once, before the app module, in both local development and
published HTML. The hosting frame supplies the app, revision and viewer.
Keep credentials out of the page.

```html
<script src="/sdk.js"></script>
<script type="module" src="./app.js"></script>
```

## Read and write rows

```js
const { milk } = window;
const notes = milk.from("notes");
const status = document.querySelector("output");
status.textContent = "Chargement…";
try {
  const viewer = await milk.auth.getUser();
  const { data, error } = await notes
    .select("id, texte")
    .eq("user_id", viewer.id);
  status.textContent = error
    ? error.message
    : data.length
      ? data.map((row) => row.texte).join("\n")
      : "Aucune note";
} catch (error) {
  status.textContent = error.message;
}
```

`auth.getUser()` resolves to `{ id, name, email }`. Only request the fields
you need with `select("id, texte")`, or use `select()` for all columns.
Chain equality filters to narrow a query. The server enforces access to rows.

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
Each `eq` creates a separate query. Insert accepts one object or an array.
Update and delete require at least one equality filter. Database operations
resolve to `{ data: rows, error: null }` (including an empty array) or
`{ data: null, error: { code, message } }`.

## Call a tool

```js
try {
  const { tenders } = await milk.connections.crispy.crispy_find_tenders({
    deadline_within_days: 7,
  });
  console.log(tenders.length);
} catch (error) {
  console.error(error.code, error.message);
}
```

Auth and tool failures reject with an Error carrying a stable `code`.
The parent forwards the current viewer's request and the server enforces
the configured allow list. Tool input defaults to an empty object.
The alias and tool namespaces reserve `then` so awaiting them cannot
trigger a call.

## Generate a typed app module

From a file directly under `packages/cli/src/`, pass the validated database
tables and manifest connections to the generator. Write the returned string
to `milk/client.ts` in the app and regenerate after schema or allow-list changes.

```ts
import { generateClient } from "../../sdk/src/generate.js";

const source = generateClient(schema?.tables ?? {}, manifest.connections ?? {});
```

The generated module has no package imports. It reads `window.milk` at
module evaluation. In an app module next to the `milk/` directory, use
the named or default export.

```ts
import { milk, type Row } from "./milk/client";

type Note = Row<"notes">;
const result = await milk.from("notes").select("id, texte");
if (result.data) {
  for (const note of result.data) console.log(note.texte);
}
```

The module checks table names, comma-separated column literals, equality
values, writes, aliases and allowed tool names. Generated `id`, `user_id`
and `created_at` are strings excluded from write fields. Tool results are
`unknown` because the allow list only describes names. Validate each tool's
output before using it.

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
