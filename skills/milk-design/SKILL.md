---
name: milk-design
description: Design a distinctive Milk dashboard, app, responsive page or detail view. Use for connected HTML components, copyable registry blocks, CSS customization, Vite and shadcn/ui.
---

# Give the app its own visual language

Decide which question the first viewport should answer, what changes after a click and what to do when there are no rows. Start with one visual hierarchy. Let the domain guide color, typography and density. Record decisions in `DESIGN.md` and local `theme.css`. Keep existing brand choices.

Use `list_blocks` or `milk blocks --json`. Reflect the actual schema in examples. For direct HTML include `/sdk.js` and write connected elements where data belongs. No build is required.

```html
<milk-metric table="ventes" column="montant" operation="sum" period="7d"
  compare format="eur" label="Ventes" live></milk-metric>
<milk-trend table="ventes" column="montant" operation="sum" period="30d"
  label="Ventes par jour" format="eur" freshness="1440"></milk-trend>
<milk-table table="ventes" columns="client,montant" labels="Client|Montant"
  detail="auto" page-size="10" label="Journal" live></milk-table>
```

The parent controls layout, gaps and font. Two ways to style the same data follow.

```css
/* Editorial report */
.rapport { --milk-surface:#fffdf7; --milk-accent:#155849; --milk-border:#d8dacd; --milk-radius:5px }
.rapport ::part(title) { font: 1.5rem Georgia,serif }
.rapport ::part(value) { font-weight:500; letter-spacing:-.055em }
/* Dense operations view */
.suivi { color-scheme:dark; --milk-accent:#a8ebce; --milk-space:14px; --milk-radius:9px; --milk-size:13px }
.suivi ::part(cell) { padding-block:6px }
```

Other hooks include `--milk-text`, `--milk-muted`, `--milk-control-radius`, `--milk-plot-height` and `::part(panel)`, `::part(refresh)`, `::part(status)`, `::part(toolbar)`, `::part(row)` and `::part(action)`. Test focus and contrast after restyling. Give the primary action a visible label. Handle narrow layouts without hiding essential values. Never manufacture metrics or interpolate across missing dates.

Place a button inside a panel with `slot="actions"`. Style table cells with `::part(primary)` for the first column and `::part(column-statut)` for a field named statut. Check that controls stay visible at narrow widths. Pair `row-action` with `record-form` from the registry to generate a form from `describe()`. Read `milk-data` before wiring writes.

## Design the shared link

Give the published `index.html` a concise `<title>` and `<meta name="description">`.
For an open public app include local, data-free branded artwork named
`milk-share.png` in the published root (1200 × 630, at most 512 KiB).
In Vite place it in `public/`. An explicit local `og:image` also works.
Milk uses the app cover or a generated poster when there is no custom file.
Inspect the result after publication with `milk share <slug> --json`.
Never publish or change access just to inspect a preview.

## Editable source and shadcn/ui

- Pick the smallest block that handles the interaction. Send `blocks` and the returned `registryRevision` with `check_app` and the matching draft tool. The CLI equivalent is `milk add kanban --dry-run` then `milk add kanban`. Keep customized copies. The resolver installs transitive modules and styles. Import from `./milk-ui/kanban.js` in a module beside the entry. Mount the returned element with `append`. The `deadlines` utility returns rows.
- For Vite run `milk add kanban --compiled`. Import the emitted module and CSS in the source entry. The Milk blocks are DOM functions. When using React mount them in a ref and clean up effects.
- In an existing React 19 app, keep its JSX plugin and add Milk to Vite. Import { MilkMetric, MilkTrend, MilkTable, MilkDocuments } from "@milk/vite/react". Use camelCase props pageSize, rowAction, onRow, onFile and onUpload. Callbacks receive a native event with detail. Style with className, CSS variables and ::part. Keep React and its types in the app.
- For React with shadcn configured, use the project’s local `shadcn info --json`, `shadcn search @shadcn -q dialog`, `shadcn view dialog` and `shadcn add dialog --dry-run`. Review files and dependencies, then `shadcn add dialog`. Customize theme tokens and preserve changes. The official registry is at https://ui.shadcn.com/docs/components and its optional skill at https://ui.shadcn.com/docs/skills.
- To use the Milk registry from shadcn, run `milk init --registry <origin>` in an existing project and inspect `components.json` before `shadcn view @milk/kanban`. Avoid installing the same block twice. Bundle all resources locally.

Verify keyboard and touch, long names, empty states, slow data, errors, 320 px and desktop. Visualize stale sources explicitly. Use `milk-verify` to check the draft.
