# Publisher

After `migrate(pool)`, mount once on the control Hono app. Install canonical origin,
request limits and the shared error boundary first. Preserve HTTPException responses.

```ts
import { registerPublisher } from "./publisher/index.js";

registerPublisher(app, {
  pool, publicOrigin, provisionDatabase,
  requireActor: auth.requireActor,
  requireAdmin: auth.requireAdmin,
});
```

The facade exports `registerPublisher(app: Hono, deps: PublisherDependencies): void`
and the dependencies type. Supply a pg Pool, canonical public origin string, two
guards of type `(c: Context) => Promise<Actor>`, and the base `ProvisionDatabase`
function. Auth owns sharing. Each operation checks active membership in PostgreSQL.
Scoped operations lock the app and any applicable grant for the transaction.
Only `apps.owner_id` conveys ownership. Admin inventory confers no access to an app.
See [ownership and deletion](#ownership-and-deletion) for the single exception.

## Requests and review

Use [the v1 HTTP contract](contract.md) and the core route keys below. Send JSON
with Content-Type `application/json`. Use opaque revision IDs and the current
integer version from the summary or checkout.

- `apps` lists accessible apps. Send `X-Milk-Drafts: 1` for current
  draft counts as an owner or editor. Bearer clients without that header
  receive only published apps. `favorite` sets a per-user flag.
  `inventory` requires an administrator and returns metadata only.
- `detail` returns live services and the caller's connection status. Credentials
  and connector registration are unnecessary for deployment. Editors and owners
  see tables and revision history. Owners also see members and can request `audit`.
- For a new app omit `version`. Send `mode: "draft"` to reserve the slug at
  version 0 with an isolated preview or `mode: "publish"` for a private
  version 1. For an existing app include its current `version`. An editor
  or owner may propose a draft. Only an owner can publish directly. Legacy
  clients can omit the mode on first publication and use `preview: true`
  for a proposal against a positive version.
  Each proposal has a distinct ID, url and immutable files. A preview never
  advances the live version. Review `changes` for added and removed database,
  table, column and connector tool permissions before approval.
- `checks` returns the diagnostics of revisions for review. Syntax and
  dependency checks run on the server as well as in the CLI. Errors can
  be saved with a draft but prevent publication. `createDraft` uses the
  current version and selected revision to copy a proposal and edit
  service declarations without transferring archives to the browser.
- `checkout` returns the live editable tree, or the latest draft at version
  zero, for an owner or editor. Use `checkoutDraft` to retrieve one exact
  proposal against the current version. An obsolete or already activated
  proposal returns 404. Keep lockfiles,
  manifests, configs, designs, tests, static modules, images and local edits in
  `source`. Include the built frontend separately in `assets`. Both are flat maps
  of relative POSIX path to standard base64. A static project includes its web
  files in both maps with the frontend prefix removed in assets.
- The owner calls `promote` on the tested preview or `rollback` on a previously
  live revision with `{version}`. A successful transition appends an activation
  and advances the version. Retrying the exact approval while still current
  returns its result. On 409 refresh detail and review again. Stale proposals
  remain visible. `preview` in history indicates a revision never activated.
  Only proposals based on the current version can advance.

The server checks canonical bytes, path safety, count and size limits, common
credential signatures and agreement with milk.yaml. Both trees are scanned
for credential literals and token signatures, including Milk tokens in binary
files. JavaScript and TypeScript schema calls can use credential field names.
Built JavaScript may contain YAML parser markers as quoted single-character
constants. Editable text still requires UTF-8 without binary control bytes.
The wire format cannot represent links. Clients must reject symlinks before
reading files. Exclude hidden files, credentials, local state, dependencies
and real data at the source. Signature checks cannot identify every sensitive
value. Use synthetic seed data only. Each publisher audit entry includes a
SHA-256 digest over the two ordered trees. Release operations always reuse
stored bytes.

## Database integration

Publisher inserts the immutable revision before calling `provisionDatabase`
on the same locked transaction client. It passes the app ID, revision ID,
acting user ID, environment and exact schema from that revision. Only isolated
previews receive optional seed data. Initial production deploy, promotion and
rollback omit the seed field entirely. Before rollback the publisher verifies
the target appears in this app’s activation history. The provisioner must
preserve physical additions when selecting an older live definition and
throw on incompatibility. A failure aborts the transaction.
Disabling the database leaves existing storage untouched. Runtime must enforce
the selected manifest even when older environments remain. No transition
writes grants, favorites or personal connections.

## Ownership and deletion

| | Active owner | Administrator, owner inactive | Everyone else |
| --- | --- | --- | --- |
| `transfer` | Yes | Yes | 403 with a role in the app, otherwise 404 |
| `deleteApp` | Yes | Yes | 403 with a role in the app, otherwise 404 |

An owner is inactive when they have no active membership in the app's
organization, usually because an administrator disabled them. The app keeps
running for its members, but nobody could publish, share or remove it. This
is the only case where an administrator stands in. While the owner is active,
an administrator has no more rights than any other member. Standing in gives
no access to sources, data or the audit trail. An administrator who needs them
transfers the app to themselves first, which the audit records.

`inventory` marks these apps with `ownerDisabled: true` for administrators, as
does `detail` when the administrator has a role in the app. `apps` omits the
flag so that released CLIs can still read it.

`transfer` takes `{userId}`, another active member of the same organization.
The new owner loses any individual grant, since ownership replaces it. The
former owner becomes an editor if they are still active and keeps no role
otherwise. Reactivating a member never restores ownership. Grants, data,
domains, organization access and the live version stay unchanged. The audit
records `owner.transfer` with both member IDs.

`deleteApp` takes `{confirm}`, which must repeat the slug in the path. It is
permanent. There is no trash and no restore short of a [database
backup](operations.md). It removes the revisions, activations, grants,
favorites and domains, and drops the schema and role of production and of
every preview. The slug is then free for any organization, and a new app with
that slug starts with a new ID and an empty database. Frames, runtime calls
and proposals of the deleted app return 404. A database query that was already
authorized either completes before the removal or fails.

Deletion locks the app like every release operation. A concurrent deployment,
promotion, grant or transfer either completes first and is deleted too, or
finds no app. If PostgreSQL refuses any step, the transaction rolls back, the
response is 503 `DELETE_FAILED` and the app keeps working.

PostgreSQL holds locks on every dropped object until commit, and its shared
lock table is finite. When ten or more previews are based on an earlier
version, their storage is released first in separate transactions of ten.
Nobody can open those previews anymore, so a later failure loses nothing.
Production and the current previews always go in the final transaction. An app
with hundreds of current previews can still exceed `max_locks_per_transaction`.
It then stays intact until an operator raises that setting.

The audit trail outlives the app. Its events keep the opaque app ID, including
a final `app.delete` with the slug, version and owner ID. No API returns them
once the app is gone. The other append-only tables stay protected by triggers.
A transaction can delete revisions and activations only for the app it names
in `milk.deleting_app`, which the publisher sets after authorization.

## Verification

From the repository root with Node and native PostgreSQL as in AGENTS.md, run

```sh
npm ci
node --import tsx --test tests/publisher/*.test.*
npm run check
npm run build
node --import tsx tests/publisher/check-build.ts
```

The PostgreSQL test starts and stops a private socket-only cluster, migrates
metadata, creates Better Auth sessions and exercises the HTTP routes. An injected
provisioning callback writes environment rows on the supplied transaction and
forces a failure to check atomicity. This suite covers the publisher boundary.
The data service owns physical schema, row-policy and PostgREST tests.
The final command validates the built portal as a real static archive.

`lifecycle.test.ts` assembles the service with its CREATEROLE database owner and
PostgREST. It compares the physical schemas, roles and memberships with their
registry after each operation, forces a failed removal and fixes the order of
concurrent requests with held locks.

The localhost integration test mounts the identity and publisher facades together.
It exercises real invitations, CLI bearer authentication, grant changes and removal.

## A cover for the application shelf

Start in the parent directory with the Milk CLI. Replace the example origin
with your Milk server and use a device token from `/tokens` at the login
prompt. The registry option configures the public [`@milk` blocks](registry.md).
Browse the gallery at `/registry/` on your Milk instance. The design option creates `DESIGN.md`.

```sh
milk login https://milk.example.org
milk init mon-app --design --registry https://milk.example.org
cd mon-app
```

Place an optional static `milk-cover.png` or `milk-cover.webp` beside the
published `index.html`. For this starter, save it in `web/` so an editor
can recover it with `milk checkout <app-url>`. For a separate build, keep
the original in the editable tree and copy it to the frontend root during
the build. Use synthetic offline data for any screenshots. Aim for 960 × 600
pixels with the subject near the center. Keep each side at most 2048 pixels
and the file at most 512 KiB. A valid PNG takes precedence over WebP.

Check the file lists with `milk deploy --dry-run --json`,
then use `milk deploy --json` for the first private publication. The cover
follows the live revision through promotion and rollback. Previews leave
the shelf unchanged. Missing or unreadable images fall back to Milk artwork.
