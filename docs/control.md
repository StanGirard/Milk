# Control Center

The React entry lives in `apps/control`. Vite runs with that directory as root.
Serve the built index for portal routes, including deep links. The browser
talks to same-origin `/api` using session cookies.

## Feature boundary

Replace `apps/control/src/features.tsx` with named component exports. The shell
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
Player owns the entire viewport, including navigation back to `/`.
Parameters arrive decoded. Encode each segment when building a URL.
The panels fetch their own detail, handle request errors and dispose of
resources on unmount. Workspace administration confers no app permissions.

## Shared styles

Use the CSS variables `--paper` (page), `--surface` (raised controls),
`--ink` (primary text), `--muted` (secondary text), `--line` (separator),
`--soft` (subtle fill), `--danger` (destructive text), `--focus` (keyboard
ring), `--radius` and `--gutter`. Colors follow system appearance.
The shell provides `.button`, `.button.primary`, `.icon-button` and
`.panel` (centered content with page gutters). Scope panel-specific styles
locally. Use system fonts and French labels.
