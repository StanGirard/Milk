# Modifier les données et les tâches depuis le Studio

Un propriétaire ou un éditeur peut préparer ces changements sans agent. Chaque enregistrement crée un brouillon à partir de la révision choisie dans le Studio. Le propriétaire garde la main sur la publication et l’activation des tâches.

## Suivre le montant des commandes payées chaque matin

1. Dans **Données**, choisissez **Créer une table**. Nommez-la `commandes`, choisissez **Équipe** et ajoutez `ttc` de type **Nombre** et `payee` de type **Vrai ou faux**.
2. Cochez **Créer trois lignes fictives**, puis **Créer le brouillon**. Les trois montants de test sont 10, 20 et 30. La première et la dernière commande sont payées.
3. Toujours dans ce brouillon, créez `releves` avec la visibilité **Relevés internes**. Ajoutez `jour` de type **Texte** et `total` de type **Nombre**.
4. Cliquez sur **Ouvrir les tâches**, puis **Nouvelle tâche**. Nommez-la `rapport`, choisissez **Tous les jours à 8 h** et le fuseau `Europe/Paris`.
5. Choisissez `releves` comme destination et **Ajouter une ligne**. Pour `jour`, choisissez **Date locale**. Pour `total`, choisissez **Somme**, la table `commandes` et la colonne `ttc`. Cliquez sur **Filtrer le calcul** et sélectionnez `payee` égale à **Vrai**.
6. Cliquez sur **Simuler la tâche**. Le résultat attendu est **40**. Enregistrez le brouillon et vérifiez-le dans **Versions**.
7. Le propriétaire peut publier la révision puis cliquer sur **Activer** dans **Tâches**. Après la première exécution, le tableau de bord peut lire la nouvelle ligne dans `releves`. Si aucune commande réelle n’est payée, la somme vaut zéro.

**Simuler la tâche** fonctionne dans le navigateur, sans requête réseau. Milk produit à chaque fois trois lignes fictives par table à partir des types de colonnes. Les données réelles et les exemples personnalisés de l’application restent en dehors de ce calcul. Les résultats d’un relevé Stripe et d’un indicateur partagé sont également fictifs. L’activation et **Exécuter maintenant** concernent la version en ligne.

## Choisir les accès aux données

| Visibilité | Lecture et écriture |
| --- | --- |
| Personnelle | Chaque personne accède uniquement à ses propres lignes. Les tâches ne lisent ni ne modifient ces données. |
| Équipe | Les membres et les invités ayant accès à l’application partagent les mêmes lignes. Une tâche peut ajouter une ligne ou modifier celles qui respectent ses conditions. |
| Relevés internes | Les membres internes de l’application peuvent lire les relevés. Les invités n’y accèdent pas. Seules les tâches ajoutent des lignes en production. |

Choisissez soigneusement la visibilité avant de publier. Une table publiée garde sa visibilité. Le Studio permet d’ajouter des colonnes à une table existante. Il conserve les lignes en production et laisse les nouvelles colonnes vides. Les champs `id`, `user_id` et `created_at` sont créés par Milk.

Les noms commencent par une lettre minuscule non accentuée et acceptent ensuite les minuscules, chiffres et tirets bas. Leur longueur maximale est de 63 caractères. Chaque colonne a un type `text`, `number`, `boolean` ou `json`.

## Réviser une tâche

**Modifier la tâche** ouvre d’abord son horaire. Vous pouvez choisir une fréquence ou une expression cron numérique à cinq champs, par exemple `30 7 * * 1-5` pour 7 h 30 en semaine dans le fuseau sélectionné. **Modifier l’action** reprend la destination, les valeurs et les conditions. **Rétablir l’action** restaure l’action d’origine tout en conservant la fréquence choisie.

Une tâche peut écrire jusqu’à 24 colonnes. Les calculs proposent le nombre de lignes, la somme, la moyenne, le minimum et le maximum. Les filtres d’un calcul et ceux d’une mise à jour sont indépendants. Toutes les conditions d’un filtre doivent être satisfaites. Une mise à jour exige au moins une condition et échoue au-delà de 1 000 lignes ciblées. Les calculs qui lisent des relevés internes écrivent uniquement dans des relevés internes.

Une version peut déclarer jusqu’à douze tâches. Après publication, une tâche créée ou modifiée est en pause. Une tâche inchangée conserve son état et sa prochaine exécution.

### Conserver un indicateur partagé

Dans **Échanges**, obtenez l’accès à un indicateur d’une autre application pour les tâches planifiées. Sur le lien, cliquez sur **Planifier un relevé** pour créer en une fois une table de relevés internes et sa tâche. Pour fixer une heure précise sans écrire de cron, choisissez **Chaque jour à…** et vérifiez le fuseau.

Pour utiliser une table existante, choisissez la révision qui contient cet import. Dans **Tâches**, sélectionnez une table de relevés avec une colonne numérique puis **Relever un indicateur partagé**. Choisissez l’indicateur et la colonne. Chaque lecture réussie enregistre la valeur et la date de création. Un accès absent ou retiré se vérifie dans **Échanges**.

### Conserver un solde Stripe

Dans **Variables**, configurez la lecture du solde Stripe. Dans **Tâches**, choisissez **Relever le solde Stripe** sur une table de relevés avec une colonne numérique pour le montant et une colonne texte pour la devise. Le montant est enregistré dans l’unité mineure utilisée par Stripe, par exemple en centimes pour l’euro. Vérifiez les autorisations dans **Versions** avant la publication.

## Comprendre ce qui passe d’un brouillon à l’autre

Milk conserve les sources du projet et applique le changement à la révision sélectionnée. Chaque aperçu possède sa propre base, initialisée à partir des exemples du projet. Les saisies manuelles de test restent dans leur aperçu d’origine. Les exemples ne sont jamais copiés en production. Dans une table personnelle, les exemples appartiennent à l’auteur de l’aperçu.

Le Studio conserve les chemins déclarés dans `services.database`. Lors de la première création, il ajoute en général `milk/schema.yaml` et, sur demande, `milk/seed.json`. Si `milk/` contient le site, ces deux fichiers vont dans `database/`. Le Studio refuse d’écraser un fichier indépendant ou des exemples existants. Si un autre propriétaire publie entre-temps, repartez de la version actuelle.

La route de création de brouillons accepte le champ `schemaChange`. Le premier exemple crée une table et le second lui ajoute une colonne dans le brouillon suivant.

```json
{
  "type": "createTable",
  "table": "commandes",
  "visibility": "team",
  "columns": { "ttc": "number", "payee": "boolean" },
  "examples": true
}
```

```json
{
  "type": "addColumns",
  "table": "commandes",
  "columns": { "ville": "text" }
}
```

Consultez le [contrat des routes](contract.md) et les [règles de données](data.md) pour l’intégration côté application.

## Vérification locale

Avec les [prérequis du projet](development.md), PostgreSQL et le navigateur Chromium de Playwright, lancez à la racine du dépôt les commandes suivantes.

```sh
npm run build
node --import tsx --test tests/tenant-runtime/schema-change.test.ts tests/studio/job-draft.test.ts
node --import tsx --test tests/e2e/backend-editor.browser.ts
```
