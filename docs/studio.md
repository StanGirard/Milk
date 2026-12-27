# Studio and app playback

Open Studio from an app card. An editor can inspect live data, retrieve
editable sources and review previews. An owner can also change membership,
read the audit log, publish a pending revision and restore an earlier
publication. Workspace administration alone gives no app permissions.
Readers open the live player.

## Review a change

1. In **Code**, copy the login and checkout commands. Use a new directory
   for each checkout. Generate the typed client with `milk types` and run
   `milk dev`. Load `/sdk.js` before importing the generated module.
2. Use **Données** for a typed query for the selected table. Studio reads
   the schema from the matching live checkout in memory. Rows come only
   from the live data endpoint under the current member’s permissions.
   Personal rows are private to their author. Team rows are shared.
3. Rebuild the project frontend and run `milk deploy --preview --json`.
   Refresh **Versions**. Review added and removed tables, columns and tool
   permissions in the publisher’s change list. Open the preview separately.
   Preview data is isolated. Connector calls can use approved synthetic
   responses from `milk/fixtures.json` or be unavailable.
4. Confirm publication as owner. If the live version changed, refresh and
   review again. Keep the original working directory and carry local edits
   into a fresh checkout. Restoring an earlier publication uses the current
   version as a precondition and preserves current memberships and data.

**Versions** also lists the errors met in browsers by the live version and by
each open preview, as described in [the SDK guide](sdk.md). Copy them to the agent
that will fix the app.

## Hand over or delete

**Accès → Propriété et suppression** is available to the owner. Transfer picks
another active member and leaves you as an editor. Deletion asks you to type
the app's slug, then removes the app, its history and all its data for good.

When an administrator disables a member, that member's apps keep running but
nobody can publish or share them. An administrator can open
`/studio/<slug>`, with the slug from **Équipe → Inventaire**, to transfer
the app or delete it. Transfer it to yourself to review its sources and data.
See [ownership and deletion](publisher.md#ownership-and-deletion).

## Synthetic connector data

The **Données fictives** label identifies local and preview connector
results. Optionally commit `milk/fixtures.json` with the editable sources,
outside the frontend directory. Use UTF-8 JSON up to 256 KiB, keyed by
manifest alias and then approved tool name. Studio’s **Code** section
offers a copyable example for apps that allow Crispy tender search.

```json
{"crispy":{"crispy_find_tenders":{"count":0,"tenders":[]}}}
```

The server checks preview eligibility, the immutable source, grants and
schemas. A missing or invalid fixture returns `PREVIEW_DENIED`. Preview
calls use no personal binding or provider network. Production ignores
fixtures. The player keeps the label outside the SDK result.

## Connections

A member attaches their own token for a connector version in **Connexions**.
Replacing or revoking it affects their apps using that version. An admin
can discover an HTTPS endpoint, inspect schemas, select read operations
individually and approve the version within ten minutes on the same service instance. Re-enter the
optional discovery token for registration if required. Token fields clear
on submission. The portal never persists these values locally.

## Player boundary

The parent selects a live or eligible preview revision and pins version
and environment on both frame and runtime requests. One sandbox receives
one port after a strict ready message from its opaque window. The parent
checks the session, validates each request and matches the reply ID.
Reload, navigation and expiry dispose of the frame and signal SDK shutdown.
The shell reloads on a persisted `pageshow` after browser history navigation.
An account switch also reloads the shell before opening a fresh frame. See [SDK](sdk.md)
and [HTTP contract](contract.md).

## Browser verification

Run from the repository root with workspace dependencies and Playwright
Chromium installed (`npx playwright install chromium`). The history test
uses full Chromium because the headless shell disables the back/forward cache.

```sh
npm run check
npm run build
STUDIO_SCREENSHOTS=/tmp/screens node --test apps/control/tests/portal.browser.mjs tests/studio/*.browser.mjs
```

The tests serve the production bundle on loopback, intercept API calls
with synthetic fixtures and load the built SDK in Chromium. Omit the
environment variable to run without screenshots.

For integrated browser verification, the service integration owner should
repeat the flow with signed-in owner, editor and reader sessions against
the assembled gateway. Compare personal and shared rows across users,
revoke access during playback, exercise preview isolation, promote with a
competing version change and confirm rollback and audit history. Verify
personal connector revocation and admin discovery against an approved
test endpoint. Keep credentials and frame URLs out of evidence.
