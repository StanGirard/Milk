# Deux vues pour les mêmes échéances

Ce prototype utilise le [format de registre shadcn](https://ui.shadcn.com/docs/registry). Il fonctionne avec du JavaScript, du CSS et des données fictives. Chaque vue reçoit la même liste de dossiers. L'app conserve le filtre quand on passe d'une vue à l'autre.

| Entrée | Sources copiées | Usage |
|---|---|---|
| `@milk/deadlines` | `deadlines.js` | Trier les échéances et ne garder que les deux prochains jours si le filtre est actif. |
| `@milk/brief` | `brief.js`, `brief.css` | Lire les dossiers dans une revue éditoriale. |
| `@milk/triage` | `triage.js`, `triage.css` | Prioriser les dossiers dans un tableau à deux colonnes. |

Chaque vue déclare `@milk/deadlines` comme dépendance. Le registre ne contient aucun accès à une API, aucun secret et aucune donnée TVC.

## Essayer en local

Depuis ce dossier, avec Node.js, npm et Python 3, valider le catalogue, générer ses fichiers statiques et le servir sur la boucle locale.

```bash
npx shadcn@4.24.1 registry validate
npx shadcn@4.24.1 build
python3 -m http.server 8085 --bind 127.0.0.1
```

Ouvrir [la démo locale](http://127.0.0.1:8085/) et changer de vue avec le filtre actif. La démo importe les modules du dossier `src/`. Le catalogue destiné à la CLI se trouve dans `public/r/` après génération.

## Copier un bloc dans un projet

Depuis un autre terminal, se placer dans un projet de test qui possède déjà un `components.json` shadcn. Vérifier que le nom local `@milk` est disponible. L'adresse ci-dessous désigne uniquement le registre lancé sur ce poste.

```bash
npx shadcn@4.24.1 registry add '@milk=http://127.0.0.1:8085/public/r/{name}.json'
npx shadcn@4.24.1 search @milk --query brief --json
npx shadcn@4.24.1 add @milk/brief --dry-run
npx shadcn@4.24.1 add @milk/brief
```

Pour afficher un dossier, ajouter un élément `<main>` à la page. Cet exemple s'utilise dans un module situé dans `src/` si le projet accepte les imports CSS.

```js
import { brief } from "./milk-ui/brief.js"
import "./milk-ui/brief.css"

const dossiers = [{ title: "Portail des médiathèques", client: "Métropole de Lyon", days: 2 }]
document.querySelector("main").replaceChildren(brief(dossiers))
```

Dans une page HTML simple, charger la feuille de style avec `<link>` comme dans [la démo](./index.html). Le champ `days` est un nombre entier de jours restants. Le deuxième argument de chaque vue active le filtre, par exemple `brief(dossiers, true)`.

Arrêter le registre puis modifier le titre dans `src/milk-ui/brief.js` du projet consommateur. L'app utilise sa copie locale. Pour installer aussi le tableau, relancer le registre et utiliser `npx shadcn@4.24.1 add @milk/triage`. Examiner les différences avant de remplacer les fichiers personnalisés.
