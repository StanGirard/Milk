# Studio and app playback

Select an app title to open it. Use **Gérer** on the app card for settings.
The draft count opens the only draft or a list of proposals if several
are waiting. **Versions**, **Accès** and **Tâches** come first. Use
**Avancé** for domains, exchanges, the audit log, code and the editor.
On a phone, choose a section in the grouped menu. An editor can inspect live data, retrieve
editable sources and review previews. An owner can also change membership,
read the audit log, publish a pending revision and restore an earlier
publication. Workspace administration alone gives no app permissions.
Readers open the live player.

## Start with a draft

Choose **Brouillon** in a template or use `milk deploy --draft --json`.
The first draft holds the address at version zero. It has a preview URL.
Its data and files are disposable. Open **Versions** to inspect the proposed
changes, see checks and run the preview. Use **Reprendre ce brouillon avec
un agent** to copy its checkout command, even when a newer draft exists.
**Demander une correction** copies the selected revision, a guarded checkout
command and the instructions for returning another draft. Share the review
link with the owner. After publication, choose **Accès**, grant a teammate
access and copy the live app link. An individual role can coexist with
organization access. Removing one does not remove the other. Authorizing
a guest email does not send an invitation. Public links and password links
are separate options for read-only access. The first publication creates a
production database at version one.

## Edit directly

Open **Avancé → Éditeur** in Studio. Choose a text
element or a palette color, or edit the application's files. Save and try
the isolated draft. The [manual editor](editeur.md) needs no agent.

In **Données**, add a table and columns. In **Tâches**, test a calculation
with sample data and schedule a report. See the [walkthrough](edition-donnees.md).
In **Échanges**, the source owner shares a single metric or insert operation
with a project. Its owner publishes a consuming draft. The [exchange
guide](echanges.md) covers automatic cards, scheduled reads and revocation.

## Review a change

When two drafts have the same author and data changes, use **Comparer les
aperçus** to see how they look. The arrows load one read-only preview at a
time. **Examiner** opens the exact proposal for review. Comparing alone
neither publishes a version nor changes the selected revision.

1. In **Code**, copy the login and checkout commands. Use a new directory
   for each checkout. Generate the typed client with `milk types` and run
   `milk dev`. Load `/sdk.js` before importing the generated module.
2. Use **Données** for a typed query for the selected table. Studio reads
   the schema from revision metadata without fetching the source tree.
   The inspector shows the live database, or the latest draft before the
   first publication. It uses the current member’s permissions.
   Personal rows are private to their author. Team rows are shared.
3. Rebuild the project frontend. Review `milk check --json` and send the proposal
   with `milk deploy --draft --json`.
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
that will fix the app. A saved draft can contain errors. Blocking diagnostics
must be fixed before publication.

## Configure a release

- In **Services**, choose a team sender or an app-specific Resend key and
  activate private Milk storage or connect an S3 bucket. Use the draft
  buttons to update the manifest. Choose an existing draft as the base
  to retain its pending changes. The app code calls the SDK. Neither
  keys nor provider endpoints go into the manifest.
- In **Tâches**, review the timezone, target, activation and pauses before
  publishing. An owner can run a job manually even when its schedule is paused.
  That changes live data. The source count advances only after a successful
  scheduled report for this version. Select a delayed source to review it or
  use **Diagnostic et suivi** to copy the details for an agent. The owner
  can exclude an optional source from the count without changing its schedule.
- In **Accès**, confirm a teammate's effective role before copying the link.
  Organization access may survive removal of an individual grant. Authorizing
  a guest email address does not send an invitation. Share the link separately.
  Guests only have access to the authorized app.
- In **Domaines**, select an organization suffix to assign a subdomain
  or connect an individual name. An administrator can prepare a root in
  **Connexions → Gérer les domaines** before the first app exists.

See [services, guest links and tasks](services.md) and [DNS setup](domains.md).
Changing a provider setting can affect an existing live app immediately.
Publishing a code revision never restores old credentials.

## Hand over or delete

Owners can use the trash button on the app card in **Mes applications**, in
both grid and list views. Studio also offers **Propriété et suppression**
under **Accès** and below the draft picker before the first publication.
Transfer picks another active member and leaves you as an editor. Deletion
asks you to type the app's slug, then removes the app, all drafts, its
history and its Milk-managed data.
Files already written to a customer S3 bucket remain there. Transferring an
app disconnects its credentials and pauses its schedules.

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

Start with the organization's configured connections. Grant just the action
the app uses. Create a project connection for a different account or endpoint.
Keep raw secrets and public variables in their own settings. The owner can
review the origin of each service before activating it.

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
