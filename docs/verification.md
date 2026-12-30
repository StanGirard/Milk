# Verify a Milk workspace in Chromium

The built suite exercises a clean Vite starter from both release tarballs,
a React 19 page, failed builds and stale output, an agent handoff, scoped
document uploads and a Dossiers upgrade from a TypeScript model. For a
focused run after building, use `node --import tsx --test tests/distribution/vite.browser.ts tests/e2e/blocks.browser.ts tests/e2e/dossiers.browser.ts tests/e2e/visibility.browser.ts`.

Run from the repository root as an unprivileged user in an isolated development
environment. Use Node 22.22+ on 22.x or Node 24, PostgreSQL 18 server and client
tools, PostgREST v18 on PATH and the Chromium version for the locked Playwright
dependency. Check that `pg_config --bindir` points to the intended PostgreSQL
installation. The test uses the [built service](server.md) with its normal
listener on an ephemeral port. Keep inbound traffic blocked.

```sh
npm ci
npx --no-install playwright install chromium firefox webkit
SHADCN_TELEMETRY_DISABLED=1 npx -y shadcn@4.24.1 --version
npm run check
npm run build
node scripts/check-built.mjs
```

The third command fills the npm cache for the offline
[registry round trip](registry-roundtrip.md). The last one runs every check
below except the image, Compose and recovery checks. To run only the workspace
journeys described in the next section, use

```sh
node --test tests/e2e/acceptance.browser.mjs tests/e2e/organizations.browser.mjs tests/e2e/engines.browser.mjs
```

The SDK check keeps Chromium's own sandbox on. On Ubuntu 23.10 and later, it
needs unprivileged user namespaces
([Chromium notes](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md)).

Browser checks run separately from the unit and integration suite. Rebuild
after product changes. Each size (1280 × 900 desktop and 390 × 844 touch)
starts with a new loopback PostgreSQL cluster, private PostgREST, server,
browser contexts and CLI homes. The [installation helper](../tests/composition/installation.mjs)
generates all credentials and removes the instance on teardown. No deployment
URL, existing login, external account or connector configuration is needed.

## What to verify

- An owner joins through bootstrap, invites two synthetic members and shares
  apps through Studio. Each member creates a device token in the portal and
  logs in to the emitted CLI via stdin. A non-admin cannot issue invitations.
- The owner deploys copies of the three [pilots](pilots.md). The viewer opens
  the real sandboxed player, saves a private note, logs a Signal observation
  and changes a team vote. Reloads read those writes through the SDK.
  Point du matin shows the disconnected Crispy state and uses its built-in
  fictional tenders. Live provider calls are outside this test.
- The editor sees the shared vote in Studio, checks out Pistes, edits its
  heading and deploys an isolated preview. The viewer cannot read sources,
  inspect raw data or load the preview. Only the owner can publish.
- Promotion leaves the live vote intact and rejects stale CLI and player
  requests. Revoking the viewer removes the frame on the next SDK request.
  Rollback and restart restore the original source while preserving the vote,
  editor access and viewer exclusion. Revoking the editor's device token
  denies CLI access while the browser session still works.

The organization scenario exercises self-service signup, three editable
templates, a checkout, invitations, scoped tokens and switching on deep links.
A user in another organization cannot read the private app. Shared users
can open the app but cannot download its source.

The engines scenario repeats signup, sign-in, app creation and opening in
Firefox and WebKit. It also opens the front page, takes a part in the stock
demonstration and fails if the content policy blocks anything. These engines send `Origin: null` for requests that
Chromium sends with the page origin, and the server only accepts its own. Set
`MILK_ENGINES=firefox` when WebKit is unavailable on the host.

## Studio, services and dashboard journeys

After `npm run build`, the following subset also runs inside the built suite.

```sh
node --import tsx --test --test-concurrency=2 tests/e2e/loading.browser.mjs tests/e2e/comptoir.browser.mjs tests/e2e/services.browser.ts
node --import tsx --test --test-concurrency=2 tests/e2e/editor.browser.ts tests/e2e/backend-editor.browser.ts tests/e2e/exchanges.browser.ts
node --import tsx --test --test-concurrency=2 tests/e2e/api-jobs.browser.ts tests/e2e/script-jobs.browser.ts
node --import tsx --test --test-concurrency=2 tests/e2e/draft-review.browser.ts tests/e2e/sharing.browser.ts tests/e2e/project-connections.browser.ts
node --import tsx --test --test-concurrency=2 tests/e2e/job-health.browser.ts tests/e2e/stock.browser.ts packages/sdk/test/charts.browser.ts
```

- Select between two drafts, hand off the chosen revision, review access
  again if sharing changes, and grant a teammate the intended role.
- Follow a paused source on mobile. Check that the summary stays at two
  of three after a test and a manual run. Run the actual local worker to
  verify recovery. Inspect per-source dates and expired access in the SDK.
- Have two accounts record and observe one stock withdrawal. Check the
  movement, the remaining balance and the reorder amount after reload.

- The loading budget uses cold Chromium contexts for sign-in and the
  library, then reloads the populated library to verify immutable scripts.
- Comptoir exercises two live sessions, aggregate totals, stale edits,
  filtering from the chart, version zero and the first publication.
- The editor starts on a chosen draft, changes a title, palette and source,
  checks undo, edits a chart, and verifies the isolated preview against real
  rows in the draft. The static canvas never executes application scripts.
- The backend editor adds tables and columns, simulates a filtered aggregate
  and updates an existing task. Exchanges links two separate apps, tries
  both operations on a draft, publishes, writes one sale, snapshots its
  total, then revokes just the metric and verifies the task is paused.
- Task checks use synthetic providers. Convert an hourly sync into a script,
  try fictional data, then test the saved draft against its own tables.
  Grouped reads must skip POST. Confirming a POST performs one request.
  A failed test remains visible and the owner can still publish.
- Services uses local DNS and Resend substitutes, a real PostgreSQL server
  and the sandboxed SDK. It tests team senders, key selection, guest entry
  and revocation, provider receipts, file access, jobs and DNS forms.
  No email is delivered to an external address. For signed S3 operations,
  use the [separate disposable MinIO check](services.md#verification).

## Continuous integration

[The workflow](../.github/workflows/ci.yml) runs on pull requests and on `main`,
as an unprivileged user, with read-only permissions and no secrets.

| Job | Commands |
| --- | --- |
| Types and tests, on Node 22 and 24 | `npm run typecheck`, `npm test`, `node scripts/licenses.mjs` |
| Build and browser | `npm run build`, `node scripts/check-built.mjs` |
| Image, install and recovery | `docker build`, `scripts/smoke.mjs` [against the image](server.md#isolated-smoke-test), `ops/test-config`, `ops/test-recovery`, `ops/test-install` |

The `CI` job succeeds only if all of them do.

## Additional checks

Run these commands after the build. The SMTP test needs OpenSSL. It starts
a loopback relay with a temporary certificate trusted only in the test
process. Google and HTTPS delivery use synthetic provider responses in
`npm run check`. The Compose checks require Docker Compose, Caddy and
the system utilities listed in [Operations](operations.md).

```sh
node --import tsx --test apps/control/tests/account.browser.ts apps/control/tests/*.browser.mjs tests/studio/*.browser.mjs tests/shelf/cover.browser.mjs tests/composition/status.browser.mjs tests/organization-ui/*.mjs
node --import tsx --test tests/dev/installed.mjs tests/distribution/notices.mjs tests/identity/smtp.mjs
node scripts/check-registry-roundtrip.mjs
node --import tsx --test tests/registry-roundtrip/chat.browser.mjs
node --import tsx --test packages/sdk/test/browser.mjs tests/runtime/browser.ts tests/runtime/services.mjs
npx --no-install playwright test examples/*/browser.spec.mjs --workers=1
./ops/test-config
./ops/test-recovery
./ops/test-install
```

## Evidence and failures

Each run prints a fresh private temporary directory containing matching PNGs
for both widths. At each capture the test checks the viewport, document and
frame widths and scans visible text and form values for generated credentials.
Studio tables can scroll inside their region. Keep the images local and delete
the directory after review.

The test checks CLI output, browser console messages and portal storage for
generated credentials. Failures report the journey stage and test source
locations. Raw Playwright errors, traces and network logs can contain one-time
values and signed asset URLs. Keep debug logging disabled when collecting
evidence and never publish those diagnostics.
