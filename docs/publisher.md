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

## Requests and review

Use [the v1 HTTP contract](contract.md) and the core route keys below. Send JSON
with Content-Type `application/json`. Use opaque revision IDs and the current
integer version from the summary or checkout.

- `apps` lists accessible live apps. `favorite` sets a per-user flag.
  `inventory` requires an administrator and returns metadata only.
- `detail` returns live services and the caller's connection status. Credentials
  and connector registration are unnecessary for deployment. Editors and owners
  see tables and revision history. Owners also see members and can request `audit`.
- `deploy` without a version creates a private app at version 1. For an existing
  app, an editor or owner sends `preview: true` and the current `version`.
  Each proposal has a distinct ID, url and immutable files. A preview never
  advances the live version. Review `changes` for added and removed database,
  table, column and connector tool permissions before approval.
- `checkout` returns the live editable tree for an owner or editor. Keep lockfiles,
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
