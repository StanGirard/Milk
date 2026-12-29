import { serviceGuide } from "../../core/src/service-guide.js";

// One text for the generated AGENTS.md and for milk guide, so an agent that
// starts from any project can recover the platform rules without a website.
export const guide = `# Editing this Milk app

A Milk app is a static page published for a team. Milk adds accounts, access rights, a database
and approved connections. There is no server code to write. \`milk guide\` prints the current
version of these notes, \`milk <command> --help\` describes a command.

For a dashboard, start with \`milk jobs <slug> --json\` and the Hourly background API refresh
section below. Use services.jobs and report tables for scheduled data, including while closed.
Choose type script to transform an approved API response or selected rows with JavaScript.
Share jobsUrl with the owner to test the draft. Inspect tests with \`milk jobs <preview-url> --json\`.
After the first scheduled slot use \`milk jobs <slug> --verify --if-version <version> --json\`.
Apps require Milk sign-in by default. Only the owner can explicitly enable anonymous access
or a password-protected visitor link in app settings. For visitors, \`(await milk.auth.getUser()).publicFields\` lists the readable team columns.
Hide write controls, private data and account features in that mode. Never embed confidential
information in assets or demo content. Sharing a live app makes its frontend readable.

## Steps

1. Read milk.yaml, DESIGN.md and the declared database schema when present.
2. Edit the sources. With a build step, rebuild before every command below. Vite needs \`base: "./"\`.
3. After changing tables or connections, run \`milk types\`. It writes the typed module milk/client.ts.
4. \`milk dev --json\` starts the app locally with Docker. Rerun it after each change, then reload the page.
   Never print the password in \`passwordFile\`. A test script may read the file and fill the login form.
5. Run \`milk check --json\` offline and fix diagnostics. Add \`--strict\` to fail on warnings too.
   With \`milk deploy --dry-run --json\`, review the actual file lists, including
   \`source\`, \`assets\`, \`excluded\` and \`notIncluded\`.
6. To resume an existing draft, pass its exact preview URL to \`milk checkout <url> --into review\`.
   Use \`milk deploy --draft --json\` to save a first draft or an update. The owner promotes
   a reviewed draft with \`milk promote <revision>\`. For an explicitly requested immediate release
   use \`milk deploy --publish --json\`. Review checks, service usage, jobs, recentRuns and problems
   with \`milk status --json\`.

Keep credentials out of source, assets and seeds, .milk/ out of Git, and review dependencies before
running them.

## Blocks, design and skills

Use milk blocks --json to choose connected tags or editable modules. For direct HTML run
milk add table metric or milk add kanban. Import copied functions from ./milk-ui/ beside
the entry module. In Vite, add @milk/vite to the plugins and use milk add --compiled.
The plugin sets relative paths, installs the SDK tag, refreshes the typed client and
checks the sources and the finished build. Use milk skills milk-design for CSS and shadcn/ui.
For React 19, import MilkMetric, MilkTrend, MilkTable or MilkDocuments from @milk/vite/react.
Use the editable record-form block to turn describe() columns into inputs. See milk skills milk-data.

## Data

For code-first models set services.database.schema to milk/schema.js or milk/schema.ts.
Export one default object with literal fields using the shape below. Keep one definition.
Use milk check --connected --json to compare it with the live version. Add columns without
changing existing names, visibility or types. Use milk.from("taches").describe() to read
the fields available to the viewer. See milk skills milk-data for examples.

\`\`\`yaml
# milk.yaml
app: mon-app
frontend: web
services:
  database:
    schema: milk/schema.yaml
    seed: milk/seed.json
\`\`\`

\`\`\`yaml
# milk/schema.yaml
tables:
  taches:
    visibility: team       # every member of the app reads and edits all rows
    columns: { titre: text, faite: boolean, echeance: text, rang: number }
  brouillons:
    visibility: personal   # each member only sees their own rows
    columns: { contenu: json }
  releves:
    visibility: report     # internal members can read, only jobs can append
    columns: { centimes: number, devise: text }
\`\`\`

- Types are text, number, boolean and json. Store dates as ISO text such as 2026-03-31.
- Every row also has id, user_id and created_at. Milk fills them. Do not declare or write them.
- Any column can be null. Names use lowercase letters, digits and _.
- Once published, tables and columns can be added but not removed, renamed, retyped or moved between
  personal and team.
- The optional seed, \`{"taches":[{"titre":"Exemple"}]}\`, fills a new local database and previews.
  Production starts empty. Use fictional rows.

## Browser SDK

Load it first in \`<head>\`, so Milk also records files that fail to load. Without TypeScript, use \`window.milk\`.

\`\`\`html
<head>
  <script src="/sdk.js"></script>
</head>
<!-- at the end of the body -->
<script type="module" src="./app.js"></script>
\`\`\`

\`\`\`js
const { milk } = window; // or: import { milk, type Row } from "../milk/client.js"
const viewer = await milk.auth.getUser(); // { id, name, email }
const { data, error } = await milk.from("taches").select("id, titre, faite")
  .eq("faite", false).order("echeance").limit(50);
await milk.from("taches").insert({ titre: "Relire" }); // one row or a list
await milk.from("taches").update({ faite: true }).eq("id", id);
await milk.from("taches").delete().eq("id", id);
\`\`\`

- A database call resolves to \`{ data, error }\`. Check \`error\` every time, including after a write.
  Nothing is sent before \`await\`: a write without it never happens.
  \`getUser()\` and connection calls throw instead.
- \`eq\` is the only filter and one is required to update or delete. Without \`order\`, row order is not defined.
- A query fails above 1,000 matching rows, before \`limit\` applies. Narrow it with \`eq\`.
- Nothing is pushed to the page. Read again after a write and let people refresh shared lists.

${serviceGuide}
## What the player blocks

The page runs in a sandbox and only loads its own files, with relative URLs. \`milk deploy --dry-run\`
points at most of these.

| Do not use | Use instead |
| --- | --- |
| \`<form>\` submission, \`onSubmit\`, \`method="dialog"\` | \`<button type="button">\`, a click handler and \`form.reportValidity()\` |
| CDN scripts, remote fonts and images, \`fetch\` to other sites | bundled packages, local files, a connection |
| localStorage, sessionStorage, IndexedDB, cookies | memory, or a personal table |
| alert, confirm, prompt, print | a message or \`<dialog>\` in the page |
| links to other pages or sites, mailto, new tabs, reload | views in one page, \`#anchors\`, an address to copy |
| downloads, blob: URLs, navigator.clipboard | a \`<textarea>\` and \`document.execCommand("copy")\` |
| .pdf and other document files | HTML, or an image of the page |
| files or modules requested over five minutes after opening | load them at the start |

## Before calling it done

- Write the interface in the team's language, French unless told otherwise, and set \`<html lang>\`.
- Give each list a loading, empty, error and ready state. The error offers a retry, the empty state
  offers the first action.
- Keep controls disabled until data is ready, and while saving. Announce results in \`<output>\` or
  \`role="status"\`. Keep what the person typed when a save fails.
- Ask before deleting, inside the page. Another member may have changed a team row since it was read.
- Label every field. Reach every action with Tab, Enter and Space, with a visible focus. Check text
  contrast (4.5:1), 200 % zoom and \`prefers-reduced-motion\`.
- Test at 390 px and on a desktop width, with no rows, one row, long names and many rows.
- Start from the job the page does, then pick a layout, colors and type that come from its subject.
  Follow DESIGN.md. Do not default to a cream page, serif titles, gradients and rounded cards.
`;

export const design = `# Direction visuelle

Répondez avant de dessiner l’interface, puis gardez ces choix d’une version à l’autre.

- **Geste principal** — que vient faire la personne, à quelle fréquence, sur quel appareil ?
- **Mise en page** — quelle forme sert ce geste : tableau dense, file à traiter, fiche, calendrier, comparaison ?
- **Couleurs** — quelles teintes viennent du sujet ou de la marque ? Une couleur d’action et un contraste d’au moins 4,5:1.
- **Typographie** — quelle police, quelles tailles, des chiffres alignés dans les tableaux ?
- **Textes** — quels mots pour le chargement, la liste vide, l’erreur et l’enregistrement ?
- **À éviter** — ce qui ferait ressembler cette page à n’importe quelle autre.
`;

export const starter = (slug: string) => `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${slug}</title>
<script src="/sdk.js"></script>
<style>
  :root { color-scheme: light dark; font: 1rem/1.5 system-ui, sans-serif }
  body { margin: 0 }
  main { max-width: 42rem; margin: auto; padding: clamp(1rem, 5vw, 3rem) }
  header { overflow-wrap: anywhere; opacity: .75 }
  h1 { line-height: 1.15; margin: .25em 0 }
  button { font: inherit; min-height: 2.75rem; padding: 0 1rem }
  :focus-visible { outline: 3px solid Highlight; outline-offset: 2px }
</style>
</head>
<body>
<main>
  <header>${slug}</header>
  <h1>Bienvenue chez vous.</h1>
  <p>Cette page est un point de départ. Remplacez-la par votre application dans <code>web/index.html</code>.</p>
  <p><output id="etat">Chargement…</output></p>
  <button type="button" id="action" disabled>Actualiser</button>
</main>
<script type="module">
  const etat = document.querySelector("#etat");
  const action = document.querySelector("#action");

  // Chargement, prêt ou erreur : le bouton reste inactif jusqu’à la réponse.
  async function charger() {
    action.disabled = true;
    etat.textContent = "Chargement…";
    try {
      if (!window.milk) throw new Error("Ouvrez cette page avec milk dev.");
      const membre = await window.milk.auth.getUser();
      etat.textContent = "Connecté avec le compte " + membre.name + ".";
      action.textContent = "Actualiser";
    } catch (error) {
      etat.textContent = "Chargement impossible. " + error.message;
      action.textContent = "Réessayer";
    } finally {
      action.disabled = false;
    }
  }

  action.addEventListener("click", charger);
  charger();
</script>
</body>
</html>
`;
