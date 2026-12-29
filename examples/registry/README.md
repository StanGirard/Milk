# Catalogue Milk

[La galerie](./index.html) présente douze blocs en JavaScript et CSS, avec des données fictives. Les réponses du guide et les délais sont simulés dans [gallery.js](./gallery.js). Les modifications restent en mémoire jusqu’au rechargement. Chaque bloc peut être repris et adapté sous [licence MIT](./LICENSE).

## Essayer la galerie

Depuis la racine du dépôt, avec Node.js 22.22+ ou 24 et Python 3, lancer les tests, générer la galerie et servir les fichiers sur la boucle locale.

```sh
node --test examples/registry/registry.test.mjs
node examples/registry/build.mjs
python3 -m http.server 8086 --bind 127.0.0.1 --directory dist/web
```

Ouvrir [la galerie locale](http://127.0.0.1:8086/registry/). Aucun paquet à installer pour la galerie. Pour travailler directement sur les sources, servir le dossier `examples` au lieu de `dist/web` et garder la même adresse.

- **Tableau de bord** — choisir une période, puis un indicateur. Parcourir les jours au clavier.
- **Comparaison** — parcourir deux périodes et consulter la répartition des inscriptions.
- **Tableau croisé** — permuter les axes, passer à la moyenne puis ouvrir une case pour voir le détail par séance.
- **Photothèque** — agrandir un tirage, ajouter une image, la choisir et tester la confirmation de suppression. Les images restent en mémoire dans cet onglet.
- **Données** — trier sur le délai et chercher « Lille ». Cocher **Simuler une erreur**, actualiser, décocher et réessayer.
- **Kanban** — déplacer une carte avec la liste de statuts. Vérifier qu’une erreur la laisse à sa place.
- **Conversation** — demander les horaires. En cas d’échec, le brouillon reste disponible.
- **Fichiers** — ouvrir **Ateliers**, puis **Programme.txt**. Remonter avec **Documents**.
- **Connexion** — choisir **Erreur**, puis **Se connecter**. Essayer **Liste vide**, **Dossiers disponibles** et **Déconnexion**.
- **Revue et tri** — cocher **D’ici 2 jours**, passer de **Revue** à **Tableau** et revenir. Deux dossiers sur quatre restent visibles.

Avec Playwright et Chromium disponibles dans l’environnement de test, lancer dans un autre terminal `node examples/registry/browser.mjs`. Un répertoire existant passé en argument reçoit les captures des deux formats.

Le [guide du registre](../../docs/registry.md) décrit les paramètres, la copie locale et la distribution shadcn sous `/r/`.
