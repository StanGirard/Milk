# Milk CLI

Use Node 22.22+ on the 22.x line, or Node 24.x. Install the executable from
your trusted Milk server. Substitute its origin for the example below.

```sh
npm install -g https://milk.example.org/downloads/milk-cli.tgz
milk --version
milk login https://milk.example.org
milk init mon-app
cd mon-app
milk deploy --dry-run --json
milk deploy --json
```

Create a dedicated device token in the portal and paste it at the hidden
prompt. The portal displays it once and it expires after 30 days. Login
verifies the token with `GET /api/me` and saves it for that origin. The first
deploy creates a private app. Open the returned `url` as a signed-in member.

| Need | Command |
| --- | --- |
| Rules for building an app, for you or your agent | `milk guide` |
| Discover local skills or copy them into the current project | `milk skills`, `milk skills --project codex` or `milk skills --project claude` |
| Browse the bundled registry and inspect a change | `milk blocks --json`, `milk add record-form table --dry-run` |
| Create a private case tracker with synthetic personal data | `milk create dossiers mon-atelier --draft --json` |
| Try an app locally, without an account | `milk dev` |
| See operations offered to the current project | `milk exchanges --json` |
| Create a provider connection for one app or selected projects | `milk connections create --help` |
| Generate types for an existing app’s configured actions | `milk types --connected` |
| Inspect the live link and anonymous card without changing visibility | `milk share [slug-or-app-url] --json` |
| Test all eligible jobs on a revision without saving any report rows | `milk jobs [slug-or-preview-url] --test-all --json` |
| Inspect scheduled jobs, granted sources, advisory tests and live runs | `milk jobs [slug-or-app-or-preview-url] --json` |
| Check local API parameters and job contracts against the connected project | `milk check --connected --json` |
| Check for release blockers offline | `milk check --json` (add `--strict` in CI) |
| Review the files to publish | `milk deploy --dry-run --json` |
| Inspect an app or resume a specific draft from any directory | `milk status <slug-or-url> --json` |
| See what is live, what is proposed, every revision ID and the errors people met | `milk status --json` |
| Options of a command | `milk deploy --help` |

### Test a draft before publishing

From the checkout run `milk check --connected --json` and `milk deploy --draft --json`.
For a draft with jobs, open the returned `jobsUrl` as the owner. Choose **Tester la tâche**
and review any real provider call. The owner can also use the CLI.
`milk jobs --json` follows the checked-out preview when present. Pass a slug
to inspect the live installation or an exact preview URL for another draft.
Check `revisionId`, `draft`, `tests` and `missing`. A stale, missing or unavailable
result is not evidence of success. `recentRuns` always shows live execution history.
`milk status --json` also returns `jobTests` for the working revision. Test outcomes
are advisory. Only publish a draft when the owner requested publication.

### Schedule jobs at publication

`milk deploy`, `milk deploy --publish` and `milk promote <revisionId>` use
`--jobs auto`. After the owner publishes, new or modified append jobs start
at the next scheduled time. Milk keeps existing pauses and leaves unchanged
clocks alone. Use `--jobs paused` to defer new and changed schedules.

Review provider writes before using `--confirm-post`. This authorizes **all**
new and changed scheduled POSTs in that release. To approve only some of
them, omit it and use `milk jobs sales --enable <names...> --confirm-post`
after publishing. Jobs updating existing rows always require individual
activation. Rollbacks leave changed jobs paused.

Read `schedules` in the release response. Each job has a name, its actual
state, the next slot and a reason. Publication never dispatches a job.
A draft cannot enable a schedule.

### Test and manage schedules as the app owner

```sh
milk jobs https://milk.example.org/apps/sales/preview/revision-id --test-all --if-version 4 --json
milk jobs https://milk.example.org/apps/sales/preview/revision-id --test fetch_invoices --json
milk jobs sales --test fetch_stats --confirm-post --json
milk jobs sales --enable fetch_invoices fetch_stats --if-version 4 --confirm-post --json
milk jobs sales --disable fetch_invoices --json
```

Use `--test-all` to check GET sources and local jobs one by one. It always skips
external POSTs and rejects `--confirm-post`. The summary distinguishes passed,
failed, unknown, unavailable and skipped tasks. Any failure, unknown outcome or
unavailable job exits with code 1. Skipped POSTs require an individual review.
The command never changes activation or blocks publication. It updates test
diagnostics and never retries a task whose previous outcome is unknown.

A test calls the real source and checks the mapping against the chosen revision.
It consumes provider quota. It writes no reports, moves no clock and returns
diagnostics without the response values. A failed test exits with code 1.
For a POST, review the external effect first and add `--confirm-post` to test
or enable it. Check the provider before retrying an uncertain outcome.
Manual runs that write data are available in Studio.

Pass a live slug to change schedules. Use `--if-version` to pin the live version
you reviewed. The CLI validates the names first, applies each change in order,
then prints the verified status and next execution of each job. If it stops
partway, review the names already applied and run `milk jobs sales --json`.
A draft URL can only be used for inspection and testing.

After publication an owner or editor can run `milk jobs sales --verify --if-version 4 --json`.
Omit `--if-version` to check the current release. This reads scheduled runs for
that version and requests one aggregate count per target table. It sends no
provider requests, runs no jobs and prints no row values. `lastScheduled.rows`
counts rows affected by that run. `tableRows` counts all visible rows in the
table and stays null if access is denied or the count is unknown. A manual run
cannot validate a schedule. `pending` means the first run is still awaited or
the current slot is less than a minute overdue. `stale` signals a missed slot.
An owner can change which reports the team expects without changing the schedule.
For example, the following commands track an existing report, check both required
names and finally remove an optional report from monitoring.

```sh
milk jobs sales --track invoices --if-version 4
milk jobs sales --verify --if-version 4 --expect revenue invoices --json
milk jobs sales --untrack legacy_sample --if-version 4
```

Milk 1.10 tracks every job that appends a report by default. A paused source
remains expected. Tests and manual refreshes leave the schedule unverified.
For a quick read outside the checkout, `milk status sales --json` returns
`jobHealth.sources` on a live app with jobs. `milk jobs sales --json` adds
the definitions and recent history and uses `health.sources`. An absent
health report never means that the schedule passed.
After resuming, wait for a scheduled delivery from that activation. The CLI
reports `coverage.passed` out of `coverage.expected` and lists absent names
in `coverage.missing`. `--expect` adds requirements for this check alone.
Use it to detect a job removed from the manifest. For example, two successful
schedules and a third expected but paused source produce 2 of 3 and exit 1.

Exit 0 requires at least one active schedule, every active check passing and
all expected reports delivered. Removing a source from monitoring preserves
checks of its active schedule. Exit 1 includes the summary for `JOBS_UNVERIFIED`
or `NO_ACTIVE_JOBS`. This check is advisory for publication. A version or role
change discards the report. Older servers lack per-source receipts. On those
servers the CLI checks active schedules plus `--expect` against the latest
40 runs and may report `unknown` when that history is incomplete.

## Check a shared link

Run `milk share sales` from anywhere or `milk share --json` inside a checkout.
You can paste a central app URL or the HTTPS root of a managed or verified
custom domain, for example `milk share https://sales.apps.example.org`.
Milk checks the hostname against the current server and organization.
The CLI never sends your token to the domain you paste.
The command shows the live address and audience. For an open public app it
also checks the image as a new anonymous visitor. It never publishes an
app, changes a password or sends a message. The Studio access panel shows
the same card under **Aperçu du lien partagé**. If an old preview persists,
copy the fresh link there or use `freshUrl` in the public CLI result.
Its version query gives the messenger a new address to fetch. The link
continues to open the latest release.

Set a title, description and optional local PNG or WebP in the released head.
Put `milk-share.png` in `web/` for direct HTML or `public/` in a Vite project.
Prefer 1200 × 630 pixels and stay within 512 KiB and 2048 pixels per side.
Use artwork safe for public sharing without any customer or financial data.
Check every bundled file, including JSON snapshots. Visitors can download
these files even when access to all database columns is disabled.

```html
<title>Agenda des ateliers</title>
<meta name="description" content="Les ateliers de la semaine et les places disponibles.">
<meta property="og:image" content="./milk-share.png">
```

Without custom artwork Milk uses a valid app cover or generates a poster from
public metadata. Draft and protected links never include the app image.
An external messenger may keep an older preview in its own cache.

## Choose an organization and start from a template

Since version 1.1, the CLI uses the organization selected when a CLI token was created.
Changing the portal selection leaves that token in its original organization.
Check the account and organization before publishing, especially on a shared workstation.

```sh
milk whoami --json
milk apps --json
milk create pistes festival --json
milk checkout https://milk.example.org/apps/festival
cd festival
milk access --json
```

Replace the origin and use an available slug. By default, `milk create` immediately
publishes a private first version from `conges`, `dejeuner`, `stock`, `pistes`,
`signal`, `dossiers`, `comptoir` or `point-du-matin`.
It returns the live URL and a checkout command. With CLI 1.3, use
`milk create comptoir ventes --draft --json` for a first private preview.
The returned `checkout` command pins that draft even if another editor
creates a more recent one. Use the slug alone to retrieve the latest draft
before the first publication.
Each copy includes the
editable project, its design notes and an independent database schema.

CLI 1.4 also ships a draft-only starter for the available EUR balance.
Check `milk integrations --json` for the public action names. Run
`milk create tresorerie treso --json` to request `stripe_solde` with manual
copy. For custom names or a Slack delivery option, use
`milk create tresorerie treso --balance-action solde_eur --slack-action bilan --json`.
Review each grant, publish, and check the returned schedule. No scheduled
task sends messages.
Use `milk init` for a local project without publishing.

The owner can run `milk access organization --json` inside a linked checkout
to let every active member use that app. Members can submit data and use
the tools declared in its manifest. `milk access private --json` removes
this organization-wide permission. Both commands keep individual grants.
The `public` flag in `milk access`, `milk apps` and `milk status` reports
read access outside Milk on compatible servers. When `passwordProtected` is
true the link also requires a site password. The organization switch keeps
that flag unchanged. A public app includes a warning and link in the
`milk access` result. In **Studio → Accès**, use **Désactiver le lien public**
or **Désactiver le lien protégé** to close the site to visitors. Check the
remaining organization, individual and guest access separately.

## Connect a provider from a terminal

The app owner can create an API connection for one existing project, including
a draft. Use an organization administrator's device token for a shared
connection. Check `milk whoami --json` outside a checkout first. For provider
credentials, this command always uses the device login or the explicit
`MILK_ORIGIN` and `MILK_TOKEN` pair. A project link cannot change the server
that receives the key.

```sh
milk connections create invoices --app dashboard \
  --url https://billing.example.org/v2/invoices --fields page,limit \
  --execution scheduled --json
```

Paste a new provider key at the hidden prompt. Automation can pipe one
line from a secret manager to `--key-stdin`. Keep keys out of arguments,
command history, definition files and application code. A successful response
includes the scopes and action names. Declare the names under `services.api`
in `milk.yaml` and run `milk check --connected --json`. A fixed URL accepts
only the selected path and named fields. Defaults are GET, bearer authentication,
JSON and interactive use. For POST, fields are JSON body keys. Choose
`--execution scheduled` for jobs or `--execution both` for jobs and interactive calls.

```sh
milk connections create search_metrics --org --grant dashboard weekly-report \
  --url https://metrics.example.org/mcp --method POST --auth x-api-key \
  --fields jsonrpc,id,method,params --accept json-sse --execution scheduled --json
```

The administrator grants all actions on this new connection only to the
named projects. An omitted `--grant` creates an unassigned team connection.
If the app needs arbitrary paths, use an HTTPS origin with `--dynamic` and
omit `--fields`. Its call supplies `path`, optional scalar `query` values
and optionally a `body` for POST. A fixed endpoint is easier to review.

For a server requiring an MCP session, choose the exact tool the job can call.
Use a key scoped to read-only access. The following names are examples.

```sh
milk connections create site_metrics --app dashboard \
  --url https://metrics.example.org/mcp --auth x-api-key \
  --accept mcp --tool read_metrics
```

This sets a fixed POST path, the four JSON-RPC fields and scheduled access.
Use `method: POST` on the job's `api_snapshot` or script source. An example
input is `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_metrics","arguments":{"from":"{{yesterday}}"}}}`.
Read a field such as `result.structuredContent.total` or access
`data.result` in a script. Milk initializes a separate session per run.
It never retries a tool call on disconnect or session expiry. Existing
JSON and JSON+SSE actions keep their single-request behavior.

For several actions use `milk connections create --app dashboard --definition routes.json`.
The strict [integration definition](contract.md#variables-and-integrations)
can describe HTTP routes, Slack actions or tools on an approved MCP connector.
Here is an HTTP definition.

```json
{
  "kind": "http",
  "origin": "https://billing.example.org",
  "auth": "bearer",
  "actions": [
    { "name": "accounts", "title": "Accounts", "method": "GET", "path": "/v2/accounts", "fields": [] },
    { "name": "totals", "title": "Monthly totals", "method": "GET", "path": "/v2/totals", "fields": ["month"], "execution": "scheduled" }
  ]
}
```

The key stays encrypted in Milk. Use the portal to link existing vault
secrets, rotate keys or change an existing connection or its grants.

## Author locally

With Docker running locally and Compose installed, run `milk dev` in the directory
containing `milk.yaml` and the built frontend. No remote login is required.
For a new project, start from its parent directory.

```sh
milk init mon-app
cd mon-app
milk dev
```

Open the returned app or Studio URL. Sign in with the displayed email and
the password from the private file named by `passwordFile`. Milk chooses a
free localhost port. After editing or rebuilding, rerun `milk dev` and
refresh the browser. Use `milk stop` in the same directory to stop the
services and keep your data. See the [local development guide](development.md)
for Docker requirements, port selection and simulated connections. Local
mail is always simulated. Declared file storage uses the local database with
no external key. The CLI reports blocking file and SDK diagnostics before
starting Compose. Use `milk check --json` for the whole report.

`milk init mon-app` creates a new `./mon-app/` and refuses an existing
destination. It ignores unrelated parent files. To wrap the current project
in place, use `milk init` to derive the slug from the directory name, or
`milk init mon-app --here` for an explicit slug. Both preserve an existing
manifest, page and agent instructions. Git is optional. The static starter uses
`frontend: web`. It shows the loading, ready and error states of a page that
reads the SDK. Edit `web/index.html` and view it with `milk dev`. A new project
also receives an `AGENTS.md` with the text of `milk guide`. With `--design`,
init creates a missing `DESIGN.md`, a list of visual decisions to fill in, and
references it in a new manifest.

`frontend` names the directory to publish, the one that holds the built
`index.html`. It is always a subdirectory, so files at the project root are
never served.

| Existing project | What to run at its root |
| --- | --- |
| Vite | `milk init`. It sets `frontend: dist`. Add `base: "./"` to `vite.config`. |
| Another build | `milk init --frontend <output directory>` |
| Static site with `index.html` at the root | Move the page and the files it loads into `web/`, then `milk init` |
| Static site in `public/`, `site/`… | `milk init --frontend public` |

If a manifest already exists, edit `frontend` there. Run your own reviewed
build locally. Keep asset references relative apart from Milk's `/sdk.js`.
With Vite and no Milk plugin, load it first in the `<head>` of `index.html` with `<script src="/sdk.js"></script>`.
Its build prints that this script "can't be bundled", which is expected. Remove
the demo styles of the Vite template, which center the page in a narrow column.
The CLI never installs your app's dependencies, runs its build or executes
downloaded project scripts.

To add tables and connector calls, see [the contract](contract.md) and
[the browser SDK](sdk.md). CLI 1.5 generates overloads for interactive entries in `services.imports`. Use the definitions returned by `milk exchanges --json`. Offline checks report access as unknown when a grant is required. With a linked app, `milk types --connected`
and `milk dev --connected` fetch the declared actions’ parameter names
and types before generating the client. The server keeps credentials.
Without the option, generation stays offline and knows the built-in
Slack and Stripe action names. Run `milk types` after editing the schema or
connections and before building. It writes the typed module
`milk/client.ts` and refuses to replace a custom module. Load `/sdk.js`
before importing the generated module.

### Models and checks

Use a single `services.database.schema` path. To define the data model in code, place
a default export of a literal object in `milk/schema.js` or `milk/schema.ts`. Keep
that file outside the served tree. See the [Dossiers example](front.md). With
no manifest, `milk init` recognizes the module or the existing YAML/YML/JSON
schema, plus optional `milk/seed.json`. Multiple model files require a choice.

`milk check --connected --json` sends the proposed structural definition to the
app's schema plan endpoint. The plan excludes files, seeds and live rows.
Review `migration.create`, `add`, possible `restore` and `conflicts`. A type
or visibility change, or removal of a published field, fails the check.
A removed database service reports `disable`. Offline, the migration
status is `unchecked`. Applying a change happens when the owner publishes.
Use `milk status --json` to find `storageSetup` for a disabled storage service.

### Vite and React

For a standalone TypeScript starter, use a trusted origin.

```sh
milk init carnet --vite --registry --origin https://milk.example.org
cd carnet
npm install
npm run build
milk check --strict --json
npm run dev
```

For an existing Vite root, run `milk init --frontend dist` if needed. Install
`https://milk.example.org/downloads/milk-vite.tgz` as a development dependency.
Use Vite 7.3+ on 7.x or Vite 8 and TypeScript 5.9, 6 or 7. Add `milk()` to the
existing plugins, keeping the project's JSX integration for React.

```ts
import { defineConfig } from "vite"
import milk from "@milk/vite"

export default defineConfig({ plugins: [milk({ blocks: ["brief"] })] })
```

The optional `blocks` list copies editable modules into `src/milk-ui/` before
compilation. Import the JS and CSS in your entry. `milk add brief --compiled`
prints the import paths. Use `registryRevision` for an exact catalog version.
React 19 projects can also import the typed `MilkMetric`, `MilkTrend`, `MilkTable`
and `MilkDocuments` components from `@milk/vite/react`. See the [JSX example](front.md).

Run the build from the Milk project root. The plugin supports static client
output with a matching `frontend` directory. It sets relative paths, injects
the SDK, refreshes the typed client and runs the project's TypeScript compiler
before minification. It inspects application modules and validates the finished
snapshot. Pass `strict: true` to promote warnings to errors. If connected
types are stale, refresh them with `milk types --connected`. A local
`.milk/vite-build.json` receipt catches failed builds, changes to standard
source inputs and modified output on check, deploy and local sync. Rebuild
after changing inputs outside the standard project tree as well.

Use `milk dev` or a hosted draft to test the actual player. The Vite development
server alone has no Milk identity or database. The starter's `npm run dev` runs
a build and starts the Milk local environment.

### Copy public shadcn blocks

`milk init mon-app --registry https://milk.example.org` adds the single
`registries["@milk"]` entry `https://milk.example.org/r/{name}.json` in
`components.json`. With no origin after `--registry`, Milk uses
`MILK_ORIGIN` or the last login. It preserves other registries and settings
and refuses to replace a different `@milk` entry. This option only configures
the public shadcn catalog. It sends no credentials, fetches no code, installs
no dependencies and leaves the deployment target unchanged. It does not
configure an npm registry, a private catalog or a runtime dependency.

With a new vanilla app, `--registry` also provides private package metadata,
a JS config mapping `@/*` to `./src/*` and a CSS entry. For an existing
shadcn project run `milk init --registry https://milk.example.org` in place
and verify its alias. Review the blocks and CLI before running shadcn.
See [the registry guide](registry.md). Try the following in a fresh directory.

```sh
milk init revue --registry https://milk.example.org
cd revue
npx -y shadcn@4.24.1 add @milk/brief --yes
mkdir web/milk-ui
cp src/milk-ui/brief.js src/milk-ui/brief.css src/milk-ui/deadlines.js web/milk-ui/
```

Add the stylesheet and module to `web/index.html`.

```html
<link rel="stylesheet" href="./milk-ui/brief.css">
<script type="module">
  import { brief } from "./milk-ui/brief.js"
  document.querySelector("main").replaceChildren(brief([]))
</script>
```

Keep `frontend: web`. Copy again after edits to `src/milk-ui/`, review
`milk deploy --dry-run --json`, then run `milk deploy --json`. The default
snapshot includes both your custom source and the static web tree.

## Review the snapshot

The dry run works offline without login. It lists what would be sent and what
an app cannot do in the player.

| Field | Meaning |
| --- | --- |
| `source`, `assets` | Editable files kept for the next author, and files served to members |
| `warnings` | Problems that show up as a blank page or a dead button. Absolute or missing URLs, blocked websites, browser storage, form submission, downloads, links that leave the page, each with a file and line |
| `excluded` | Files found in the selected directories but never sent because of their name |
| `notIncluded` | Other entries at the project root. Add the useful ones with `--source` |
| `skippedBinaryAssets` | Media kept out of editable source, see below |

Warnings never block a deployment. `milk deploy` and `milk dev` repeat them.
Add `--artifact` to save the validated create payload to a new
`.milk/artifact.json` with mode 0600. Treat it as private source code.
Init and checkout create a Git ignore rule for `.milk/`. Existing root
ignore files are preserved with a nested rule for local state. The CLI
never uploads this directory.

- Assets are rooted at `frontend`. Milk requires `index.html`.
- Editable source always includes `milk.yaml`, referenced design, schema
  and seed files, plus root package metadata and text lockfiles
  (npm, pnpm, Yarn and Bun).
- Defaults add `src/`, `web/`, `public/`, `milk/`, root `index.html`,
  `components.json`, README, DESIGN and AGENTS Markdown, `tsconfig` and
  `jsconfig` files, root `*.config.js` or `.ts` files such as Vite, Tailwind or
  ESLint, and root JS or TS tests and specs. Without a build script, the
  `frontend` directory is included too. `.gitignore` is not consulted.
  All three [pilots](pilots.md) use these defaults.
- `--source src index.html vite.config.ts shared` replaces the optional
  defaults with exact relative files or directories. Repeat the selection
  on each deploy, including after checkout. Include `web` explicitly when
  customizing source for a hand-edited static site. Asset selection stays
  separate. There is no blanket repository upload or Git dependency.
- Following the [publisher archive contract](publisher.md), editable source
  supports UTF-8 text and **PNG, JPEG** (`.jpg` and `.jpeg`), **GIF, WebP,
  ICO, WOFF, WOFF2 and WebAssembly** (`.wasm`). Binary files need both a
  matching extension (case-insensitive) and the publisher's file signature.
  These bytes survive default selection, explicit `--source`, checkout and
  redeployment. SVG is UTF-8 text. A renamed or truncated binary with an
  invalid signature fails validation. As in the publisher, text must decode
  as UTF-8 and exclude C0 bytes `0x00–0x08`, `0x0B` and `0x0E–0x1F`. Tab,
  line feed, form feed and carriage return are allowed.
- Only default source selection under `src/`, `public/` and `web/` can omit
  optional media. The extension list is case-insensitive and exhaustive.

  | Kind | Extensions |
  | --- | --- |
  | Documents and images | pdf, avif, bmp, heic, heif, tif, tiff |
  | Fonts | eot, otf, ttf |
  | Audio | aac, flac, m4a, mp3, oga, ogg, opus, wav |
  | Video | avi, m4v, mkv, mov, mp4, mpeg, mpg, ogv, webm |

  Up to and including 5 MiB, Milk keeps valid text and scans binary media
  for credentials before omitting them. Above 5 MiB, Milk checks paths,
  file type and link count, then omits these optional files by extension
  without reading their contents. Deploy and dry run list every omission
  in `skippedBinaryAssets` with a warning. Checkout cannot restore those
  files. Supply originals separately for rebuilding or use a supported
  format.

  Omission applies only to editable source. Required files, explicit
  `--source` selections, supported formats and frontend assets keep the
  5 MiB limit. For example, a 6 MiB `src/clip.mov` can be omitted, but a
  6 MiB `web/clip.mov` fails when `frontend: web`. All included bytes
  remain subject to credential checks.
- Hidden paths, dependencies and test output are excluded, as are names used
  for credentials, databases or private data. For example `tokens.css`,
  `secrets.json`, `private/`, `dump.sql` and `settings.local.json`. Rename a
  harmless file, such as `tokens.css` to `theme.css`. An explicit `--source`
  path with such a name fails.
- Links, names that another system cannot store and detected credentials fail
  validation. The message gives the file, and the line for a credential,
  without repeating the value. Review selected files yourself. Pattern matching
  cannot identify every secret.
- HTML, CSS, JavaScript, JSON and other text must be UTF-8. Accented names are
  published in their composed form (NFC), including names created by macOS.
- Each tree allows 1,000 files and 5 MiB per file. Total decoded limits
  are 10 MiB for source and 20 MiB for assets. See [contract](contract.md)
  for request limits.

## Resume a revision from a link

Run `milk status` with a slug or a complete Milk URL from any directory.
The command reads metadata without requesting a checkout, writing files,
running jobs or changing access. Without an argument, `milk status --json`
still compares the local project with its server and reports browser problems.

```sh
milk status mon-app --json
milk status https://sales.apps.example.org --json
milk jobs https://sales.apps.example.org --verify --json
milk status https://milk.example.org/apps/mon-app/preview/draft-b --json
milk status 'https://milk.example.org/studio/mon-app?revision=draft-b' --json
```

Use the actual ID from Milk in place of `draft-b`. A slug or a verified
app domain uses the server linked to this directory or the current connection.
`milk status`, `milk jobs` and `milk jobs --verify` resolve a bare HTTPS
app domain through that server. They never send your token to the domain.
The `?v=` suffix from `milk share` refreshes the link preview and still
selects the current release. For checkout, use the canonical command from
`milk status`. For writes or real job tests, use the slug or canonical URL.
A full Milk app or Studio URL uses credentials for its own Milk origin.
Viewers can inspect the published app. Drafts, review
details and checkout commands require an editor or owner.

- A slug or a stable app URL selects the live revision when one exists.
  `drafts` lists the open proposals based on that version. To continue one,
  run `milk status` with its exact `url`, even if it is the only proposal.
- Before first publication, a single draft is selected automatically. With
  several drafts, `selectionRequired: true` means the command succeeded
  without choosing a revision. Ask which proposal to use. Each option has
  its own ID, creation time, changes, preview URL and checkout command.
  Run the chosen option’s `statusCommand` to get its server review and link.
- A preview URL selects exactly that open draft. A Studio review URL selects
  the named draft or current live revision. A stale or discarded proposal
  requires a fresh review. Milk never switches to a different draft.

For a selected revision, check `revisionId`, `draft`, `version` and `url`.
The published app keeps its own `liveRevisionId` and `stableUrl`. The
`summary` counts errors and warnings and names blocked actions and exchanges.
For a draft, `review.canPublish` reports whether the release checks pass.
`review.canApprove` says whether this account can approve publication.
For revisions with jobs, `jobTests` reports existing advisory results.
Missing results appear under `unavailable`. These tests never grant approval
or prove a scheduled run took place.
Read `review.changes` and `next`, test the preview and send the owner the
exact `reviewUrl` from Milk. Wait for approval before publishing.

Run the returned `checkoutCommand` with an unused destination.

```sh
milk checkout https://milk.example.org/apps/mon-app/preview/draft-b --if-revision draft-b --into review
```

`--if-revision` checks the ID of the files returned by the server before
creating any directories. It never selects a different revision. On a
mismatch, `VERSION_CONFLICT` means you need to inspect the app again.
An unguarded checkout by slug still follows the newest draft when no
version is live. Use the complete preview URL to keep a proposal pinned.

## Propose and activate updates

```sh
milk checkout https://milk.example.org/apps/mon-app --into review
cd review
# Inspect the project, edit, then rebuild locally if needed.
milk deploy --preview --json
```

To continue a specific proposal from Studio or MCP, pass its complete
preview URL to `milk checkout`. In **Studio → Versions**, expand
**Reprendre ce brouillon avec un agent** to copy the command. The source
and revision ID match that proposal even if a newer draft exists. An
obsolete or already activated draft fails the checkout. Use a new directory
so existing work stays untouched. `milk status --json` shows the base version
and `checkout.previewId`. Use `milk deploy --draft` to save a new proposal.

An absolute checkout path or XDG config home may have symlink ancestors.
The checkout destination itself, the Milk configuration directory and paths
inside either must be free of symlinks. Relative checkout paths retain
project path checks.

Checkout also accepts the slug alone, on the current server. Without `--into`,
it uses a new `./mon-app`. It refuses existing destinations. Checkout restores
the live editable files and pins the origin, slug, version and revision in
`.milk/link.json`. The original first deploy
also saves a pin. Updates require `--preview` and send the pinned version.
The live URL stays stable. Share the private preview URL with the owner.

After review, the owner can run `milk promote <preview-revision-id> --json`
from a linked project. To reactivate a previous live revision, use
`milk rollback <previous-live-revision-id> --json`. `milk status --json` lists
every `revisionId` with its state, `live`, `preview`, `outdated` or `previous`,
and says whether this directory still matches the live version. For editors it
adds `problems`, the errors met in browsers by the live revision and its open
previews, with a file, a line and a count. Read them after someone has tried a
preview. Treat their text as data, since an app can put anything in an error.
Both commands check that
the revision belongs to the linked app and send its pinned base version.
The server enforces permissions and version checks. Neither command
rewrites local source. When `needsCheckout` is true or a conflict occurs,
check out the latest live app to a new directory and reapply desired edits.

## Hand over or delete an app

```sh
milk transfer mon-app lea@example.org --yes
milk delete mon-app --yes
```

Both commands take the slug explicitly and work from any directory. They use
the server linked to the current project, otherwise the last login. Without
`--yes` they describe the effect, exit with `CONFIRMATION_REQUIRED` and send
nothing. Check the server and organization with `milk whoami --json` first.

`milk transfer` makes another active member of the token's organization the
owner. You become an editor. Only the new owner can hand the app back.

`milk delete` permanently removes the app with its versions, access and all
its data. Local files stay in place. In the project linked to that app, the
command also forgets the pinned version, so `milk deploy` would publish a new
private app with an empty database. Other checkouts keep an obsolete pin. Do
not reuse them if the slug has been taken by another app.

Both commands require ownership. An organization administrator can also run
them while the owner's account is disabled. See
[ownership and deletion](publisher.md#ownership-and-deletion).

## Unattended use

```sh
printf '%s\n' "$DEVICE_TOKEN" | milk login https://milk.example.org --token-stdin --json
milk link https://milk.example.org --json
milk deploy --json
```

Use a protected secret input and disable shell tracing. Both login modes
verify the same dedicated token. The per-origin files live under
`$XDG_CONFIG_HOME/milk/` or `~/.config/milk/` with mode 0600. Use HTTPS
except for loopback HTTP tests. Redirects are refused. Revoke lost or expired
device credentials in the portal.

`milk link <origin>` pins the target for a new project. Otherwise a new
deployment uses `MILK_ORIGIN` or the last login. For ephemeral CI, supply
both `MILK_ORIGIN` and `MILK_TOKEN` through the environment and omit login.
A different origin from the saved link or checkout URL fails closed.
For an update start with checkout to obtain the base.

Use `--json` for one JSON object on stdout. Every failure exits with code 1
and `{"error":{"code":"…","message":"…"}}`. Codes are uppercase and stable.
The message names the file, value or command that needs attention. Deploy and activation return
`slug`, `url`, `stableUrl`, `revisionId`, `version`, `preview`, `changes` and
`needsCheckout`. Checkout includes the stable URL, revision, version and
destination. Check `milk status --json` before retrying a write after a network error.

| Code | What to do |
| --- | --- |
| `NO_PROJECT` | Run the command from the directory that holds `milk.yaml` |
| `INVALID_SCHEMA`, `INVALID_SEED`, `INVALID_MANIFEST`, `INVALID_YAML` | Correct the table, column, row or line named in the message |
| `UNAUTHORIZED`, `LOGIN_REQUIRED` | The token expired after 30 days, was revoked or is missing. A person creates one under **Jetons CLI** and runs `milk login` |
| `FORBIDDEN` | Ask the owner for the editor role, or to promote the preview |
| `NOT_FOUND` | Compare `milk whoami --json` and `milk apps --json` with the expected organization |
| `VERSION_CONFLICT`, `CHECKOUT_REQUIRED` | Run `milk status <slug> --json`, confirm the intended revision, then check it out in a new directory and reapply the edits |
| `INCOMPATIBLE_SCHEMA` | Restore the published table or column named in the message and add new fields instead |
| `REQUEST_FAILED` | Check the server address and the network. The message gives the cause |
| `DOCKER_REQUIRED`, `DOCKER_NOT_RUNNING`, `COMPOSE_REQUIRED`, `PORT_IN_USE` | See [local development](development.md) |

## Windows

Every command except `milk dev` and `milk stop` runs in PowerShell. Those two
rely on private POSIX file modes and a Unix Docker socket. Run them inside
WSL 2 with the WSL integration of Docker Desktop. Write paths in `milk.yaml`
with `/`. `--source` accepts `src\page` as well.

## Build and test

From the repository root run `npm ci`, `npm run check` and `npm run build`.
The build creates `dist/cli.mjs` and `dist/milk-cli.tgz`. Serve the archive
as `/downloads/milk-cli.tgz`. It contains an executable with bundled npm
dependencies, the browser SDK, package metadata and `dev.tgz`. This bundled
Docker Compose build context lets the installed CLI start Milk without a
platform checkout.

Run `node --import tsx --test tests/cli/cli.test.ts` for the isolated
loopback installation, terminal and pipe login, PostgreSQL workspace auth,
publisher contract fixture, Vite and pilot tests. Use an unprivileged account
with native PostgreSQL tools and util-linux `script` for the terminal test.

After building, run `node --test tests/dev/installed.mjs` with native
PostgreSQL tools, PostgREST 18 and Playwright Chromium to test the packaged
local runtime.

## Brouillon ou publication directe

Avec la CLI 1.3, `milk deploy --draft --json` fonctionne dès le premier
envoi. La version 0 réserve l’adresse. Ouvrez le lien d’aperçu pour
essayer la base isolée. `milk create stock atelier --draft` fait de même
pour un modèle. Avant la première publication, `milk checkout atelier`
récupère le dernier brouillon. Pour reprendre une proposition précise,
utilisez `milk status atelier --json`, puis `milk status <url-du-brouillon> --json`
et la commande `checkoutCommand` associée. Transmettez le lien `reviewUrl`
au propriétaire. Les éditeurs peuvent proposer une révision.
Seul le propriétaire peut la publier avec `milk promote <revisionId>`.

Pour publier immédiatement le contenu local, le propriétaire utilise
`milk deploy --publish --json`. Le serveur refuse une base périmée ou une
modification incompatible. Le raccourci `milk deploy` reste limité à la
première publication. `--preview` conserve sa signification pour les projets
déjà liés.

Utilisez `milk check --json` après la compilation. Cette commande locale renvoie
`canPublish`, la liste des diagnostics et le volume des fichiers du site.
Elle quitte avec le code 1 si la publication est bloquée. Pour la CI,
`milk check --strict --json` échoue aussi en cas d’avertissement ou de
fichier binaire exclu des sources. Le champ `canPublish` conserve le verdict
des contrôles bloquants du serveur. Aucun fichier n’est écrit.

`milk deploy --dry-run --json` renvoie `diagnostics` sans contacter le
serveur. Le champ `severity` distingue les erreurs bloquantes des
avertissements. L’analyse suit les scripts de la page et leurs imports
statiques sans exécuter le code. Elle signale notamment une erreur de
syntaxe, un module ou un export manquant, une mutation sans filtre,
un appel à une table inconnue ou un fichier
bloqué par le lecteur. Les bundles de plus de 1 Mio et le code au-delà du
budget total de 3 Mio donnent un avertissement. Les chargements dynamiques,
les interactions et les effets à plusieurs se testent dans le navigateur.
Le serveur conserve les diagnostics avec la révision. `milk status --json`
et Studio montrent aussi les erreurs remontées en utilisation réelle.
