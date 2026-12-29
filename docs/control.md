# Control Center

The React entry lives in `apps/control`. Vite runs with that directory as root.
Serve the built index for portal routes, including deep links. The browser
talks to same-origin `/api` using session cookies.

## Feature boundary

`apps/control/src/features.tsx` lazy loads the routes and warms them on navigation intent. The shell
only renders panels for a signed-in user. Each receives `PanelProps` with
`user: Actor` (id, name, email), `isAdmin: boolean`, `navigate(path: string): void`
for root-relative portal paths and `refresh(): void` to reload the session
and remount the current view. The actor has the same shape as in the HTTP contract.

| Export | Path | Additional props |
| --- | --- | --- |
| Connections | `/connections` | none |
| Studio | `/studio/:slug` | `slug: string` |
| Player | `/apps/:slug` or `/apps/:slug/preview/:revisionId` | `slug: string`, `previewRevisionId?: string` |

Studio and Connections sit in the shared main region below the header.
Player owns the entire viewport. Only a draft has a preview bar. On live
sites a corner badge leads to `/`. Signed-in users can move the badge,
reload the site and, with edit rights, open **Réglages de l’application**
or copy context for their agent. Anonymous visitors see **Built with Milk**.
Parameters arrive decoded. Encode each segment when building a URL.
The panels fetch their own detail, handle request errors and dispose of
resources on unmount. Workspace administration confers no app permissions.

## Navigation

Pages under the shared header (`/`, `/tokens`, `/variables`, `/connections`, `/members` and
`/studio/:slug`) change without reloading the document. `navigation.ts`
intercepts ordinary clicks on same-origin links, so panels keep using plain
`<a href>`. Each change moves focus to `#content` and updates the title. Back and
Forward restore the scroll position, search, draft and pin filters, and grid or list layout from `history.state`. Studio records the active section in the URL fragment. It checks access on each visit before rendering that section. The Player, sign-in and any change of organization still
load a fresh document. Wrap those in `leave()` so the action stays pending
until the document is replaced.

`useResource(path, { keep: true })` and `useLoad(load, { keep: true })` keep the
last answer visible while it reloads. `useResource` also remembers it for the
next visit in the same document. That cache lives in memory and is dropped
when the session ends.

## Front page

When `/options` reports open signup, a visitor without a session sees
`apps/control/src/home` at `/`. Private installations, failed Google returns
and expired sessions show sign-in there instead. The page loads in its own
chunk. The browser selects one AVIF for the [laiterie poster](illustration.md).
A separate three.js chunk starts after the poster decodes or after a short
timeout. The examples share a horizontal scroll container. Inactive panels
are inert but keep their local changes while a visitor switches examples.
Choosing a demo template carries its allowlisted name through sign-in to the
setup form. Only an explicit submission creates a project.

The three examples and the on-demand Comptoir dashboard are apps from `examples/`, unchanged, with the
real SDK in an iframe sandboxed with `allow-scripts`. The server reads its files
from `dist/starters` at `/demo/:slug/:file`. `demos.ts` answers the app's requests
from rows kept in memory, so a visit writes nothing and a reload starts over.

`stages.tsx` places the sentence, the carton and the window of each
demonstration. `scene.ts` draws the one in view with a single renderer and moves
its canvas from one to the next. `carton.ts` builds the brick with labels from
`labels.ts`, `stream.ts` the pour and `tank.ts` the milk that fills the window.
Their units are CSS pixels, which lets the milk level match the iframe that then
fades in.

The scene draws only while a carton is moving or milk is flowing. On a machine
that cannot keep up it goes straight to the last picture. With reduced motion,
without WebGL, after a lost context or if the chunk fails to load, the app shows
beside the sentence at once. The first example, Congés, is interactive while
the scene loads. Its carton pours on demand. A metered browser requesting
reduced data can use the examples without downloading the WebGL scene.

`portal.webp` is a capture of **Mes applications** with fictional people, and
`public/preview.jpg` one of the front page for link previews (1200×630). Replace
them when those screens change. The server adds the image's absolute address to
the page. To capture both screens on a temporary local installation after a build, run `PRODUCT_CAPTURES=/tmp/milk-product node --import tsx --test tests/e2e/loading.browser.mjs`. It writes a 1200×630 JPEG and a 1888×992 PNG. Encode the latter with `ffmpeg -i /tmp/milk-product/portal.png -c:v libwebp -quality 91 -compression_level 6 -frames:v 1 /tmp/milk-product/portal.webp` before replacing the assets.

An unknown address answers 404. Browsers get the portal, which says so, and
other clients get the JSON error.

## Editing and sharing

The library checks for a new deployment every 5.5 seconds while visible.
Unchanged catalogs return 304 after rechecking permissions. The most recent
eligible release or draft authored by the signed-in person gets one read-only
frame. A custom cover takes over after the first 15 minutes. Other cards keep
their posters until the person chooses the eye button. The larger preview
follows the newest draft or release and supports phone and desktop viewports.
No schedule, write, external request or preview observation is triggered by
the preview bridge. The card opens the app as usual. The gear opens settings.

The player and the Studio Versions panel let owners and editors copy a brief for their existing agent. It contains the canonical app or preview URL, the selected revision, the base version and instructions to prepare a draft. It omits free text, credentials and row data. A blocked clipboard falls back to selectable text. A blank project opens its private preview.

The Studio lazily loads the [manual editor](editeur.md), [data and task
editors](edition-donnees.md) and [shared operations](echanges.md). A
`?revision=` query pins a draft. The section follows the URL fragment
(`#editeur`, `#donnees`, `#taches`, `#echanges`, `#variables`, `#api`, `#acces`). The publisher checks the
app and base revision on every save. The visual canvas uses a sandbox and
a fixed, script-free document. The actual draft runs in the regular player.

## Stale tabs

A 401 replaces the workspace with sign-in, says that the session expired and
keeps the address. The portal also checks `/me` when a hidden tab comes back.
A 403 on a request carrying `X-Milk-Organization` makes the shell read
`/organizations` again. If another tab switched the session, a dialog offers
to return to the displayed organization or continue in the new one. If only
the member's rights changed, the navigation adapts.

## Credentials and access

The main navigation opens **Variables et secrets** for organization and
project settings. **Connexions** loads the service directory, then email,
storage or domains on demand. A saved personal account or a link from an
app opens **Mes comptes**. Existing integrations can still use the
[optional MCP interface](mcp.md).

The account menu opens `/tokens` for CLI installation and sign-in. The
new token can be copied separately until the user leaves this page.
Leaving, reloading or revoking it clears component state. Never write it
to browser storage, history.state or a URL.

The owner can open **Accès** and select **Rendre publique** or **Partager
avec un mot de passe** to share a read-only site outside Milk. Only the
current live assets and explicitly selected team columns are available.
Visitors to a protected site must enter the password. Use **Gérer le lien**
to change it, remove it or edit visible columns. Saving invalidates visitor
sessions. On a shared computer, use **Options Milk → Verrouiller le lien**
to end this site's 12-hour visit without signing out of a workspace.
A public viewer has a `publicFields` map on `await milk.auth.getUser()`.
Use it to hide editing controls and request only visible columns. Use
**Voir comme un visiteur** to check the published app without leaving the
owner session. Reverting to private protects subsequent requests.

## Shared styles

Use the CSS variables `--paper` (page), `--surface` (raised controls),
`--ink` (primary text), `--muted` (secondary text), `--line` (separator),
`--field` (input border),
`--soft` (subtle fill), `--danger` (destructive text), `--focus` (keyboard
ring), `--radius` and `--gutter`. Colors follow system appearance.
The shell provides `.button`, `.button.primary`, `.icon-button` and
`.panel` (centered content with page gutters). Scope panel-specific styles
locally. Use the shared typeface and French labels.

## Local verification

With the workspace dependencies and Playwright Chromium installed, run from
the root. The first command exercises path matching independently of the UI.

```sh
node --import tsx --test apps/control/tests/routes.test.ts
npx vite build apps/control --outDir ../../dist/web --emptyOutDir
CONTROL_SCREENSHOTS=/tmp/screens node --test apps/control/tests/portal.browser.mjs
node --test tests/organization-ui/portal.browser.mjs
CONTROL_SCREENSHOTS=/tmp/screens node --test apps/control/tests/home.browser.mjs
```

The browser test previews the production bundle on loopback and intercepts
API requests inside Chromium. It covers both keyboard navigation on desktop
and a touch viewport, including sign-in, invitations, one-time values,
permissions, session expiry, filtering, persistence, errors and retry.
The organization spec adds navigation, two tabs, agent setup and repeated clicks.
The home spec uses the three demonstrations, with and without the scene.
Omit `CONTROL_SCREENSHOTS` to run without saving images. The fixtures exercise
the client contract only. Test server authorization with the integrated
service separately.

Use Ctrl+K or Command+K to focus search, Escape to clear it and Enter to
open a single match. Reloading an invitation after fragment removal
requires reopening the original link. Neither invitations nor CLI tokens
are saved to browser storage by the portal.
