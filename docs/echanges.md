# Échanges entre applications

L’app **Commandes** calcule les ventes payées. L’app **Pilotage** affiche ce
total, en conserve une observation chaque matin et permet à son équipe de
saisir une commande. Les deux apps peuvent rester privées. Chacune garde sa
base, ses membres, ses versions et ses secrets.

Le propriétaire de Commandes choisit une opération, une app destinataire de
la même organisation et les usages permis. Le propriétaire de Pilotage
accepte l’opération en publiant une version qui l’importe. Avant de publier,
il faut donc vérifier qui a accès à Pilotage. Tous ses membres internes, y
compris les lecteurs, peuvent utiliser les opérations interactives de cette
version, même sans accès à Commandes. Les invités externes et les jetons
d’agent ne peuvent pas lancer ces appels.

## Tout faire dans le Studio

1. Dans **Commandes → Studio → Échanges → Partager**, choisissez **Nouvelle opération**.
   Sélectionnez une table d’équipe, puis **Lire un indicateur**. Nommez-le
   `ventes`, choisissez **Somme**, la colonne du montant et le filtre des
   commandes payées. Enregistrez le brouillon puis choisissez **Vérifier et publier**.
2. Sur l’opération publiée, choisissez **Autoriser une app**. Sélectionnez
   **Pilotage**. Si votre collègue gère ce projet privé, demandez-lui le
   code disponible dans **Échanges → Recevoir**. Le code identifie le projet
   et son propriétaire. Cochez les usages voulus et confirmez.
3. Dans **Pilotage → Studio → Échanges → Recevoir**, choisissez **Utiliser**.
   Donnez un nom local à l’indicateur. Pour un modèle HTML Milk, cochez
   **Afficher une carte dans l’application**. Choisissez son titre, son format
   et une valeur fictive facile à reconnaître. **Centimes en euros** affiche
   7,20 € pour la valeur 720 sans modifier le chiffre transmis.
   Enregistrez puis ouvrez le brouillon.
   La carte apparaît en bas de la page. Pour un projet compilé, utilisez
   le code proposé dans **Utiliser dans le code** et reconstruisez le projet.
4. Si vous avez autorisé les tâches, cliquez sur **Planifier un relevé**.
   Choisissez la fréquence, le fuseau et le nom de la nouvelle table.
   Milk prépare dans un seul brouillon la tâche et la table de relevés
   internes. Pour réutiliser une table, passez par [Tâches](edition-donnees.md).
   Après publication, le propriétaire peut essayer **Exécuter maintenant**,
   vérifier la valeur datée dans **Données**, puis activer la tâche.
   Pour afficher l’historique dans Pilotage, ajoutez une [courbe](editeur.md#ajouter-une-courbe-à-un-tableau-de-bord)
   sur la colonne `valeur`.
5. Pour recevoir une saisie, recommencez avec **Ajouter une ligne** côté
   Commandes et **Ajouter un formulaire dans l’application** côté Pilotage.
   Essayez l’envoi fictif et vérifiez les membres de Pilotage avant publication.
   Les appels réels apparaissent dans **Échanges → Activité** des deux projets.

**Configurer** permet de modifier le titre ou de décocher l’affichage en gardant
l’appel SDK. Si la carte a été modifiée à la main dans `index.html`, Milk
préserve ces changements. Retirez alors le bloc personnalisé dans **Éditeur →
Fichiers** avant de demander une nouvelle carte.

Les sections suivantes décrivent le même principe pour un projet développé
avec le CLI ou un agent. Avec MCP, `list_exchanges` donne les mêmes offres
que `milk exchanges --json` dans le projet destinataire.

## 1. Publier les opérations dans Commandes

Dans `schema.yaml`, les montants de cet exemple sont en centimes.

```yaml
tables:
  orders:
    visibility: team
    columns:
      net: number
      paid: boolean
      label: text
```

Dans `milk.yaml`, chaque opération reçoit un nom stable.

```yaml
app: commandes
frontend: web
services:
  database:
    schema: schema.yaml
  exports:
    ventes:
      type: metric
      table: orders
      aggregate: sum
      column: net
      where:
        paid: true
    ajouter:
      type: insert
      table: orders
      fields: [label, net, paid]
```

Une **mesure** renvoie un seul nombre. `count` compte les lignes sans
`column`. `sum`, `avg`, `min` et `max` portent sur une colonne numérique.
Le résultat vaut zéro si aucune valeur ne correspond. Les filtres fixes de
`where` s’appliquent ensemble, y compris les comparaisons à `null`.
Les tables `team` et `report` sont admises.

Une **commande** ajoute une ligne dans une table `team`. Tous les champs
listés sont obligatoires. Seuls `text`, `number` et `boolean` sont admis.
Les tables `personal`, les colonnes JSON et les colonnes système restent
inaccessibles. L’appelant ne choisit ni la table, ni le filtre, ni des
colonnes supplémentaires.

Exécuter `milk check --json`, puis publier Commandes. Un export déclaré
dans un brouillon figure dans la revue de cette version. Seules les
opérations publiées peuvent être accordées.

## 2. Autoriser Pilotage et choisir les usages

1. Si Pilotage n’existe pas encore sur le serveur, y enregistrer un premier
   brouillon avec `milk deploy --draft --json` pour lui donner un identifiant.
2. Dans **Studio → Échanges** de Commandes, sélectionner Pilotage ou utiliser
   les identifiants de projet et de propriétaire communiqués par son
   propriétaire. Les projets privés inconnus restent absents de la liste.
3. Accorder à Pilotage la mesure `ventes` pour l’interface et les tâches,
   puis la commande `ajouter` pour l’interface. Une commande ne peut pas
   s’exécuter en arrière-plan.
4. Depuis le répertoire de Pilotage, exécuter `milk exchanges --json`.
   Copier chaque `offers[].definition` dans `services.imports` sous un alias
   local. Les identifiants ci-dessous sont fictifs. L’app peut réduire les
   usages accordés en mettant l’un des deux indicateurs à `false`.

## 3. Afficher la mesure et conserver l’historique

Dans le `schema.yaml` de Pilotage, la table de rapport accepte les écritures
des tâches et reste en lecture seule pour les utilisateurs de l’app.

```yaml
tables:
  historique:
    visibility: report
    columns:
      montant: number
```

Le `milk.yaml` de Pilotage utilise les alias `ca` et `saisir`.

```yaml
app: pilotage
frontend: web
services:
  database:
    schema: schema.yaml
  imports:
    ca:
      source: 3051d28d-6748-4a68-a9b9-b9048f40f340
      operation: ventes
      contract: 3b386d04-f06c-4c7e-9097-984e2a41f175
      type: metric
      interactive: true
      scheduled: true
    saisir:
      source: 3051d28d-6748-4a68-a9b9-b9048f40f340
      operation: ajouter
      contract: da55d837-8892-4c06-b2a7-c653a18f4256
      type: insert
      interactive: true
      scheduled: false
      fields:
        label: text
        net: number
        paid: boolean
  jobs:
    chaque_matin:
      cron: "0 8 * * *"
      timezone: Europe/Paris
      action:
        type: app_snapshot
        app: ca
        table: historique
        column: montant
```

`action.app` désigne l’alias dans `services.imports`. La tâche lit la mesure
publiée directement dans PostgreSQL, puis écrit dans la colonne numérique du
rapport de Pilotage. Elle fonctionne sans utilisateur connecté et sans
déclencher de code dans le navigateur ou une autre tâche.

Le SDK s’utilise directement depuis le front.

```js
const { value, simulated } = await milk.apps.call("ca")
const euros = new Intl.NumberFormat("fr-FR", {
  style: "currency", currency: "EUR"
}).format(value / 100)

async function enregistrer(numeroCommande, ligne) {
  return milk.apps.call("saisir", ligne, {
    idempotencyKey: "commande/" + numeroCommande
  })
}

// À la validation du formulaire, appeler par exemple
// await enregistrer("demo-42", { label: "Abonnement", net: 9900, paid: true })
```

Appeler `enregistrer` à la validation du formulaire et conserver le même
numéro pour toutes les tentatives de la même soumission. Le reçu renvoie
`{ id, simulated }`. Son identifiant est indépendant de la ligne insérée.
La même clé et les mêmes valeurs renvoient le même reçu, même si les
champs changent d’ordre. Réutiliser la clé avec des valeurs différentes
échoue avec `APP_IDEMPOTENCY_CONFLICT`.

La clé accepte 1 à 128 lettres ASCII, chiffres ou caractères `_ . / : -`.
Un texte de commande est limité à 4 096 caractères et l’entrée JSON à
32 Kio. Les déclarations sont limitées à 32 imports et 32 exports par
projet, 24 champs par commande et 16 conditions par mesure.

## 4. Tester en aperçu et publier

Le développement local et les aperçus utilisent uniquement
`milk/fixtures.json` de la version examinée. Les exemples sont indexés par
alias local et ne contiennent que des données synthétiques.

```json
{
  "$apps": {
    "ca": { "value": 148900 },
    "saisir": { "id": "demo-42" }
  }
}
```

Milk ajoute `simulated: true`, valide les entrées comme en production et
n’ouvre aucune connexion vers l’autre base. Une réponse manquante ou
incorrecte donne `APP_FIXTURE_MISSING` ou `APP_FIXTURE_INVALID`. Cette
indication apparaît dans la revue et concerne l’aperçu. Les tâches
`app_snapshot` ne s’exécutent pas en simulation.

Un brouillon peut être enregistré en attendant un accord. Au déploiement,
à la promotion du brouillon et au retour à une ancienne version, Milk
vérifie la déclaration, l’autorisation active et la correspondance des
champs et usages. Après publication, exécuter la tâche une fois et vérifier
le rapport, puis l’activer dans le Studio. Une nouvelle tâche démarre en
pause. Un changement de définition ou de contrat exige une réactivation.
Une mise à jour du front seule conserve la prochaine échéance.

## Contrat HTTP et autorisations

Les routes de gestion ont le préfixe `/api`. Le catalogue est accessible
aux propriétaires et éditeurs de l’app. Dans le navigateur, le propriétaire
voit également ses autorisations sortantes, ses projets connus et le journal.

| Requête | Résultat |
| --- | --- |
| `GET /apps/:slug/exchanges` | `project`, `revisionId`, `version`, `projects`, `exports`, `grants`, `offers`, `events` |
| `PUT /apps/:slug/exchanges` | Création, modification ou retrait d’un accord par le propriétaire de la source dans sa session navigateur |
| `GET /apps/:slug/review/:revisionId` | `exports` proposés et état de chaque import dans `exchanges`, avec la disponibilité des exemples |
| `POST /apps/:slug/runtime` | Requête de port `apps.call` de la version courante avec `args: {name, input, idempotencyKey?}` |

Pour le `PUT`, reprendre les identifiants renvoyés par le catalogue. Le
champ `target` identifie le projet qui utilisera l’opération.

```json
{
  "revisionId": "c0aecc75-284b-4109-a988-e42164c2911b",
  "version": 1,
  "operation": "ventes",
  "target": {
    "id": "304a2862-cab1-4667-8fa9-c5499320ab7c",
    "ownerId": "proprietaire-exemple"
  },
  "interactive": true,
  "scheduled": true
}
```

Pour modifier ou retirer un accord, ajouter son champ `revision` issu de
`grants[]`. La valeur `revisionId` reste celle de la version publiée de la
source. Les deux indicateurs à `false` retirent l’accord. Une révision
obsolète donne `CONFIG_CHANGED` et exige de relire le catalogue.

| Code | Suite à donner |
| --- | --- |
| `INVALID_EXPORT`, `INVALID_JOB` | Corriger les diagnostics de la déclaration ou du schéma avant publication. |
| `APP_NOT_CONNECTED` | Vérifier les propriétaires actifs et demander un accord au projet source. |
| `APP_CONTRACT_CHANGED` | Relire `milk exchanges --json`, reprendre la définition proposée et republier. |
| `APP_MODE` | Vérifier séparément les droits de l’interface et de la tâche. |
| `APP_INPUT` | Vérifier les champs, les types et la clé de la commande. |
| `APP_RATE_LIMIT` | Espacer les appels et réessayer ultérieurement. |
| `JOB_ACCESS` | Vérifier la mesure autorisée, mettre à jour l’import si nécessaire et réactiver la tâche. |

## Garanties du moteur

- L’accord est lié aux identifiants des deux projets et à la définition de
  l’opération. Modifier le calcul, son filtre ou les champs d’écriture
  invalide les accords concernés. Réordonner les mêmes champs reste permis.
- Le retrait de l’usage planifié met les tâches correspondantes en pause.
  Le retrait total, le transfert d’un des deux projets et la suppression du
  projet rompent le lien. Une nouvelle autorisation reçoit un nouvel
  identifiant. Un retour arrière ne rétablit aucun accord retiré.
- La commande s’exécute sous le rôle PostgreSQL de la source. La ligne,
  le reçu, la notification de changement et la trace de réussite sont
  validés ensemble. La ligne porte `user_id = app/<id du projet appelant>`.
  Les empreintes de la clé et des valeurs sont conservées avec le reçu
  pendant la vie du contrat. Après révocation, vérifier les opérations
  métier déjà effectuées avant d’émettre une nouvelle commande.
- Les tâches écrivent sous `job/<nom>`. Si la lecture ou l’écriture échoue,
  aucune ligne de remplacement n’est ajoutée. Le journal des tâches conserve
  le résultat d’exécution. Une perte d’accès constatée arrête la planification.
- Le journal des échanges affiche les 40 derniers événements disponibles.
  Le sens suit l’appel. Commandes reçoit l’appel (`in`), Pilotage l’émet
  (`out`). Les traces distinguent `ok`, `replayed` et `failed` sans enregistrer
  les paramètres, les clés d’idempotence ou le résultat métier. Les événements
  de plus de 24 heures sont purgés au prochain usage de la même opération
  entre ces projets.
- Le moteur limite chaque couple de projets, opération et mode à 5 000
  appels sur 24 heures et 30 appels par acteur sur une minute.
