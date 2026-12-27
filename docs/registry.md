# Héberger et utiliser le registre Milk

Le registre shadcn distribue des fichiers modifiables dans `src/milk-ui/`. Les blocs fonctionnent sans bibliothèque, CDN ni appel au registre à l’exécution. [Essayer les trois blocs avec des données fictives](../examples/registry/README.md).

| Entrée | Fichiers copiés | Usage |
|---|---|---|
| `@milk/deadlines` | `deadlines.js` | Trier les dossiers et filtrer les échéances. |
| `@milk/brief` | `brief.js`, `brief.css` | Lire les dossiers dans une revue éditoriale. |
| `@milk/triage` | `triage.js`, `triage.css` | Séparer les urgences des dossiers à planifier. |
| `@milk/connection-state` | `connection-state.js`, `connection-state.css` | Afficher l’état d’une source et proposer une nouvelle tentative. |

Les deux vues déclarent `@milk/deadlines` comme dépendance commune. Le bloc de connexion peut être installé seul.

## Générer et servir le catalogue

Depuis la racine du dépôt avec Node.js 22.22+ ou 24, générer les fichiers statiques. La validation avec la CLI est facultative.

```sh
node examples/registry/build.mjs
(cd examples/registry && npx shadcn@4.24.1 registry validate)
```

Publier le contenu de `dist/registry/` sous `/r/` sur le serveur choisi. Servir `/r/registry.json` pour la recherche et `/r/{name}.json` pour chaque entrée avec le type `application/json`. Les fichiers individuels contiennent les sources et leurs chemins de destination. Résoudre les chemins indépendamment des paramètres de recherche comme `?limit=100&offset=0`.

Pour un essai local, servir uniquement le dossier généré à la racine d’un serveur temporaire.

```sh
python3 -m http.server 8086 --bind 127.0.0.1 --directory dist/registry
```

## Découvrir et copier les blocs

Dans un autre terminal, ouvrir un projet de test avec un `components.json` shadcn et un alias `@/*` vers `./src/*`. Vérifier que le nom local `@milk` est libre. Pour le serveur temporaire, exécuter les commandes suivantes.

```sh
npx shadcn@4.24.1 registry add '@milk=http://127.0.0.1:8086/{name}.json'
npx shadcn@4.24.1 search @milk --json
npx shadcn@4.24.1 add @milk/brief @milk/triage @milk/connection-state --dry-run
npx shadcn@4.24.1 add @milk/brief @milk/triage @milk/connection-state
```

La recherche renvoie quatre entrées. La simulation annonce sept fichiers dans un projet vierge. Vérifier les différences avant de remplacer des fichiers personnalisés.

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
- Le bloc ne demande aucun identifiant et ne confère aucun droit. Garder les secrets côté serveur. Le [code de l’aperçu](../examples/registry/index.html) montre comment tester chaque réponse sans service distant.
