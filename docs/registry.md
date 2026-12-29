# Héberger et utiliser le registre Milk

Le registre shadcn distribue des fichiers modifiables dans `src/milk-ui/`. Les blocs fonctionnent sans bibliothèque, CDN ni appel au registre à l’exécution. [Découvrir les treize entrées avec des données fictives](../examples/registry/README.md).

| Entrée | Fichiers copiés | Usage |
|---|---|---|
| `@milk/record-form` | `record-form.js`, `record-form.css` | Transformer les colonnes d’une table en formulaire et obtenir les modifications validées. |
| `@milk/data-table` | `data-table.js`, `data-table.css` | Rechercher, trier et paginer les données. |
| `@milk/kanban` | `kanban.js`, `kanban.css` | Déplacer une tâche après enregistrement. |
| `@milk/comparison` | `comparison.js`, `comparison.css` | Comparer deux périodes et visualiser une répartition. |
| `@milk/dashboard` | `dashboard.js`, `dashboard.css` | Explorer des indicateurs quotidiens. |
| `@milk/agent-chat` | `agent-chat.js`, `agent-chat.css` | Dialoguer avec une fonction de réponse locale ou distante. |
| `@milk/pivot` | `pivot.js`, `pivot.css` | Croiser deux axes et explorer les écarts par cellule. |
| `@milk/media-library` | `media-library.js`, `media-library.css` | Choisir, ajouter et consulter des images privées. |
| `@milk/file-explorer` | `file-explorer.js`, `file-explorer.css` | Parcourir les fichiers fournis par l’application. |
| `@milk/deadlines` | `deadlines.js` | Trier les dossiers et filtrer les échéances. |
| `@milk/brief` | `brief.js`, `brief.css` | Lire les dossiers dans une revue éditoriale. |
| `@milk/triage` | `triage.js`, `triage.css` | Séparer les urgences des dossiers à planifier. |
| `@milk/connection-state` | `connection-state.js`, `connection-state.css` | Afficher l’état d’une source et proposer une nouvelle tentative. |

Seuls `brief` et `triage` dépendent de `@milk/deadlines`. Chaque autre bloc fonctionne seul. On peut aussi copier directement la paire JS/CSS depuis [src](../examples/registry/src/) dans le répertoire statique de l’application. Conserver la [notice MIT](../examples/registry/LICENSE) avec les copies.

## Installer depuis Milk

La CLI contient les fichiers de cette version. `milk blocks --json` présente aussi les quatre éléments intégrés au SDK. `milk add record-form table --dry-run` donne la liste des fichiers puis `milk add record-form table` les ajoute. En HTML, les styles et le SDK sont référencés dans `index.html`. Pour un projet compilé, utilisez `--compiled` et reprenez les imports JS et CSS indiqués. Avec MCP, `list_blocks` fournit les exemples et la révision à épingler.

Pour une fiche dynamique, appelez `recordForm({columns, row, labels, required, omit})` avec les colonnes renvoyées par `describe()` et la ligne ouverte. `choices` configure des listes, `multiline` les textes longs. `changes()` rend un objet limité aux modifications ou `null` si un champ est invalide. `isDirty()` aide à prévenir la perte de données à la fermeture. Le [modèle Dossiers](front.md) illustre la lecture et l’écriture.

## Générer et servir le catalogue

Depuis la racine du dépôt avec Node.js 22.22+ ou 24, générer les fichiers statiques. La validation avec la CLI est facultative.

```sh
node examples/registry/build.mjs
(cd examples/registry && npx shadcn@4.24.1 registry validate)
```

Le portail peut pointer vers `/registry/` ou directement vers `/registry/#kanban`. Après la construction du portail, le script écrit `dist/web/registry/index.html` et les ressources locales de la galerie. Servir ce répertoire sous `/registry/`, y compris `src/`, avant le renvoi vers la page principale du portail. Les liens sont relatifs et les fragments ne nécessitent aucune route supplémentaire.

Publier le contenu de `dist/registry/` sous `/r/` sur le serveur choisi. Servir `/r/registry.json` pour la recherche et `/r/{name}.json` pour chaque entrée avec le type `application/json`. Les fichiers individuels contiennent les sources et leurs chemins de destination. Résoudre les chemins indépendamment des paramètres de recherche comme `?limit=100&offset=0`.

Pour un essai local, servir uniquement le dossier généré à la racine d’un serveur temporaire.

```sh
python3 -m http.server 8086 --bind 127.0.0.1 --directory dist/registry
```

Pour tester `@milk/agent-chat` dans le lecteur sur ordinateur et mobile, lancer
`npm run build` puis `node --import tsx --test tests/registry-roundtrip/chat.browser.mjs`
depuis la racine avec PostgreSQL, PostgREST v18 et Chromium de Playwright installés.
Le test utilise une instance locale temporaire et des réponses fictives.

## Découvrir et copier les blocs

Dans la galerie Milk, ouvrir **Configurer le registre @milk**. La commande utilise l’origine de la page et le chemin `/r/{name}.json`. L’exécuter une fois dans le projet shadcn, puis copier la commande du bloc actif. Les boutons **Revue** et **Tableau** alternent entre `@milk/brief` et `@milk/triage`. Si le navigateur bloque le presse-papiers, copier manuellement le texte sélectionné.

Sur un hébergement statique séparé, adapter l’URL à l’emplacement réel des JSON. Par exemple, si `dist/registry/` est publié sous `/catalogue/`, utiliser `npx shadcn@4.24.1 registry add '@milk=https://milk.example.org/catalogue/{name}.json'`. La galerie seule (`dist/web/registry/`) ne contient pas ces JSON.

Pour le serveur temporaire à la racine, ouvrir un projet de test avec un `components.json` shadcn et un alias `@/*` vers `./src/*`. Vérifier que le nom local `@milk` est libre. Pour le serveur temporaire, exécuter les commandes suivantes.

```sh
npx shadcn@4.24.1 registry add '@milk=http://127.0.0.1:8086/{name}.json'
npx shadcn@4.24.1 search @milk --json
npx shadcn@4.24.1 add @milk/brief @milk/triage @milk/connection-state @milk/data-table @milk/kanban @milk/dashboard @milk/comparison @milk/agent-chat @milk/file-explorer @milk/pivot @milk/media-library @milk/record-form --dry-run
npx shadcn@4.24.1 add @milk/brief @milk/triage @milk/connection-state @milk/data-table @milk/kanban @milk/dashboard @milk/comparison @milk/agent-chat @milk/file-explorer @milk/pivot @milk/media-library @milk/record-form
```

Le catalogue comporte treize entrées et vingt-cinq fichiers JS et CSS. Vérifier les différences avant de remplacer des fichiers personnalisés.

Pour un hébergement sous `/r/`, adapter les origines dans la section `registries` de `components.json`. L’espace `@team` est facultatif et permet à une équipe de publier ses propres variantes. Garder `@milk` si ces variantes référencent `@milk/deadlines`.

```json
{
  "registries": {
    "@milk": "https://milk.example.org/r/{name}.json",
    "@team": "https://team.example.org/r/{name}.json"
  }
}
```

## Adapter une copie locale

Arrêter le serveur du registre. Dans le projet de test, remplacer `Le Brief` par `Ma revue` dans `src/milk-ui/brief.js`. Enregistrer cette page sous `index.html` à la racine du projet.

```html
<!doctype html>
<html lang="fr">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mes dossiers</title>
<link rel="stylesheet" href="./src/milk-ui/brief.css">
<link rel="stylesheet" href="./src/milk-ui/connection-state.css">
<main></main>
<script type="module">
  import { brief } from "./src/milk-ui/brief.js"
  import { connectionState } from "./src/milk-ui/connection-state.js"

  const rows = [{ title: "Portail des médiathèques", client: "Ville du Lac", days: 2 }]
  const results = document.createElement("div")
  const source = connectionState({
    label: "Suivi des dossiers",
    async onConnect() {
      results.replaceChildren(brief(rows))
      return rows
    }
  })
  document.querySelector("main").append(source, results)
</script>
</html>
```

Lancer `python3 -m http.server 8087 --bind 127.0.0.1` dans ce projet de test et ouvrir [la copie locale](http://127.0.0.1:8087/). **Se connecter** affiche **Ma revue** même sans accès à Internet. Le serveur local permet au navigateur de charger les modules ES.

## Brancher les données

- `brief(rows, urgentOnly)` et `triage(rows, urgentOnly)` renvoient un élément HTML. Importer la feuille de style correspondante. Chaque dossier contient `title` et `client` (textes) et `days` (entier positif ou nul). Le filtre `true` garde aujourd’hui, demain et après-demain. Conserver ce booléen dans la page pour changer de vue sans perdre le filtre.
- `connectionState({ label, onConnect })` renvoie une section initialement déconnectée. Donner à chaque source un nom distinct. Le bouton appelle la même fonction pour se connecter, réessayer ou actualiser. La région de statut annonce les changements.
- Dans `onConnect`, charger et afficher les données autorisées par l’application. Renvoyer un tableau de résultats, `[]` pour une source vide ou `null` pour une déconnexion. Une exception ou une réponse inattendue déclenche **Réessayer**. Le bloc ne montre jamais le détail de l’exception. Effacer les données précédentes dans l’application lorsque l’accès prend fin.
- Le bloc ne demande aucun identifiant et ne confère aucun droit. Garder les secrets côté serveur. Le [code de l’aperçu](../examples/registry/gallery.js) montre comment tester chaque réponse sans service distant.

## Paramètres des cinq autres blocs

Chaque fonction renvoie une section HTML et reçoit un objet avec `label: string` (nom accessible) et les paramètres ci-dessous. Les valeurs sont affichées en texte brut. Charger la feuille CSS du même nom que le module. Les [exemples exécutables](../examples/registry/gallery.js) montrent tous les imports relatifs.

| Fonction | Paramètres en plus de `label` |
|---|---|
| `dataTable` | `columns: Record<string,string>`, `rows?: Row[]`, `pageSize?: number` (10 par défaut), `load?: () => PromiseLike<Row[] \| Result>` |
| `kanban` | `columns: Record<string,string>`, `tasks: Task[]`, `onMove?: (id: string, next: string, previous: string) => Promise<void>` |
| `comparison` | `points: Array<{ label, value, previous, previousLabel? }>`, 2 à 366 mesures positives ou nulles. `format` et `tick` règlent les formats des valeurs et graduations. `initialIndex` choisit un jour (indice à partir de zéro). `onChange(point, index)` reçoit le point initial puis chaque changement du repère à la souris, au clavier ou au toucher. |
| `breakdown` | Dans `comparison.js`, `items: Array<{ label, value }>`, jusqu’à 8 catégories. Voir le [tableau de bord Comptoir](../examples/comptoir/web/app.js) |
| `pivot` | `rowName`, `columnName`, `entries: Array<{row, column, value}>`, `format?`, `onSelect?({row, column, count, sum})` |
| `mediaLibrary` | `storage: milk.storage`, `allowDelete?: boolean`, `onSelect?(file)` |
| `dashboard` | `metrics: Record<string,string>`, `points: Array<{date: string, values: Record<string,number>}>` |
| `agentChat` | `messages?: Message[]`, `onSend: (text: string, history: Message[]) => Promise<string>` |
| `fileExplorer` | `entries: Entry[]`, `onOpen: (file: Entry) => Promise<void>` |

```ts
type Row = Record<string, string | number | boolean | null>
type Result = { data: Row[] | null, error: { message: string } | null }
type Task = { id: string, title: string, column: string, detail?: string }
type Message = { role: "user" | "assistant", text: string }
type Entry = { id: string, name: string, detail?: string, children?: Entry[] }
```

- **Tableau croisé** — fournir des libellés de lignes et de colonnes non vides et des valeurs finies positives ou nulles. Chaque paire peut apparaître plusieurs fois. Une case vide est distincte de zéro. Les moyennes des marges tiennent compte de chaque observation. La sélection conserve les axes originaux après permutation. Limiter à 100 entrées distinctes par axe et 2 000 cases.
- **Photothèque** — déclarer le [stockage](services.md) personnel ou partagé, puis le connecter dans Studio. Le bloc charge six images par page et en lit deux à la fois. Les suppressions exigent `allowDelete: true`, une confirmation et les droits sur le fichier. Enregistrer `file.id` dans une colonne texte pour retrouver une sélection.
- **Table** — associer chaque clé visible à son libellé dans `columns`. Le filtre et le tri portent sur les lignes chargées. Donner un entier positif pour la pagination. Si `load` est fourni, il remplace `rows` dès le montage et à chaque actualisation. Une erreur efface les anciennes lignes et permet une nouvelle tentative.
- **Kanban** — utiliser des identifiants uniques et une clé de `columns` pour chaque `column`. Le déplacement reste local sans `onMove`. Pour le conserver, enregistrer le changement dans cette fonction et rejeter la promesse si la mise à jour échoue ou ne touche aucune ligne. La carte change de colonne après confirmation. Au prochain montage, fournir les tâches relues par l’application.
- **Indicateurs** — fournir au plus un point par date UTC `AAAA-MM-JJ`, avec une valeur finie positive ou nulle pour chaque clé de `metrics`. Les totaux couvrent les 7, 14 ou 30 jours calendaires jusqu’au dernier point inclus. Les jours absents restent sans observation.
- **Conversation** — la fonction reçoit le texte et une copie des échanges précédents. Renvoyer une réponse non vide. Le bloc ajoute les deux messages ensemble en cas de succès et garde le brouillon en cas d’échec. L’application décide de la conservation des échanges.
- **Fichiers** — la présence de `children` indique un dossier, même vide. La recherche porte sur le dossier courant. Seuls les fichiers déclenchent `onOpen`. Vérifier les droits sur l’identifiant au moment de l’ouverture.

Pour les données chargées avant le montage, utiliser `connectionState` pour annoncer le chargement et les erreurs. Retirer les vues quand l’accès prend fin. Aucune fonction de rappel ne remplace le contrôle des droits par le service.

### Utiliser un bloc dans React

Les blocs portent leurs types en commentaires JSDoc. Dans un projet TypeScript, ajoutez `"allowJs": true` aux `compilerOptions` de `tsconfig.app.json` ou de `tsconfig.json`. Sans cette option, la compilation échoue avec `TS7016`.

Chaque fonction renvoie un élément HTML. Ce composant l’insère et le retire avec la page. Déclarez la fonction `create` hors du composant ou avec `useCallback`, sinon le bloc est recréé à chaque rendu.

```tsx
import { useEffect, useRef } from "react"
import { milk } from "../milk/client"
import { dataTable } from "./milk-ui/data-table"
import "./milk-ui/data-table.css"

function Block({ create }: { create: () => HTMLElement }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const view = create()
    host.current!.replaceChildren(view)
    return () => view.remove()
  }, [create])
  return <div ref={host} />
}

const notes = () => dataTable({
  label: "Notes",
  columns: { texte: "Texte" },
  load: () => milk.from("notes").select("id, texte").order("created_at")
})

export default function App() {
  return <main><h1>Mes notes</h1><Block create={notes} /></main>
}
```

Dans un projet Vite neuf, videz `src/index.css` et `src/App.css`. Les styles de démonstration centrent la page dans une colonne étroite.

### Exemple avec le SDK facultatif

Dans une application Milk disposant d’une table `notes`, charger `/sdk.js` avant le module. Le bloc accepte directement le résultat de la requête. Pour une page statique autonome, omettre le script SDK et remplacer `load` par `rows: [{ texte: "Préparer la revue" }]`.

```html
<link rel="stylesheet" href="./src/milk-ui/data-table.css">
<main id="notes"></main>
<script src="/sdk.js"></script>
<script type="module">
  import { dataTable } from "./src/milk-ui/data-table.js"
  document.querySelector("#notes").append(dataTable({
    label: "Notes",
    columns: { texte: "Texte" },
    pageSize: 5,
    load: () => window.milk.from("notes").select("id, texte")
  }))
</script>
```
