# Catalogue Milk

[La démo](./index.html) réunit deux vues des mêmes dossiers et un bloc de connexion indépendant. Les trois blocs utilisent des modules JavaScript natifs et du CSS. Les données fictives et le délai simulé restent dans la démo.

Depuis la racine du dépôt, avec Node.js 22.22+ ou 24 et Python 3, lancer les tests, générer le catalogue et servir la démo sur la boucle locale.

```sh
node --test examples/registry/registry.test.mjs
node examples/registry/build.mjs
python3 -m http.server 8085 --bind 127.0.0.1 --directory examples/registry
```

Ouvrir [l’aperçu local](http://127.0.0.1:8085/).

- Cocher **D’ici 2 jours**. Passer de **Revue** à **Tableau** et revenir. Deux dossiers sur quatre restent visibles.
- Choisir **Erreur** puis activer **Se connecter**. Pendant le chargement, le bouton conserve le focus et ignore les activations supplémentaires.
- Choisir **Liste vide** puis **Réessayer**. Choisir **Dossiers disponibles** puis **Actualiser**. Pour revenir au début, sélectionner **Déconnexion** et actualiser.

La démo charge directement les fichiers de `src/`. Le [guide du registre](../../docs/registry.md) explique comment servir `dist/registry/`, copier les blocs avec shadcn et les adapter hors ligne.
