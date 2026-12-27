# Verify a Milk workspace in Chromium

Run from the repository root as an unprivileged user in an isolated development
environment. Use Node 22.22+ on 22.x or Node 24, PostgreSQL 18 server and client
tools, PostgREST v18 on PATH and the Chromium version for the locked Playwright
dependency. Check that `pg_config --bindir` points to the intended PostgreSQL
installation. The test uses the [built service](server.md) with its normal
listener on an ephemeral port. Keep inbound traffic blocked.

```sh
npm ci
npx --no-install playwright install chromium
npm run check
npm run build
node --test tests/e2e/acceptance.browser.mjs
```

The last command runs separately from the unit and integration suite. Rebuild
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
