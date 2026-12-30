# Connecter un agent à Milk par MCP

Milk expose un serveur MCP à l’adresse `/mcp` de votre instance. Un agent compatible peut y créer une application, préparer une nouvelle version, la publier et la partager. Rien n’est à installer sur l’ordinateur.

## Se connecter

Créez un jeton dans **Jetons CLI**, puis gardez-le dans une variable d’environnement ou un gestionnaire de secrets. Ne le collez pas dans la conversation. Remplacez `https://milk.example.org` par l’origine de votre instance.

```sh
read -rs MILK_TOKEN && export MILK_TOKEN
```

**Claude Code** lit `.mcp.json` à la racine du projet et remplace la variable au démarrage. Le fichier ne contient pas le jeton.

```json
{
  "mcpServers": {
    "milk": {
      "type": "http",
      "url": "https://milk.example.org/mcp",
      "headers": { "Authorization": "Bearer ${MILK_TOKEN}" }
    }
  }
}
```

**Codex** lit la variable indiquée par son nom. La commande de [configuration MCP de Codex](https://developers.openai.com/codex/cli/reference/) utilise `--bearer-token-env-var` et ne contient aucune valeur secrète. Démarrez Codex dans le terminal qui porte la variable.

```sh
codex mcp add milk --url https://milk.example.org/mcp --bearer-token-env-var MILK_TOKEN
```

Tout autre client doit accepter un serveur HTTP avec un en-tête `Authorization`. Les connecteurs qui exigent une connexion OAuth, comme ceux de claude.ai et de ChatGPT, ne sont pas encore pris en charge.

## Donner à l’agent les guides et le registre

Milk fournit cinq guides ciblés. `milk-build` couvre la création et la reprise, `milk-design` le rendu et shadcn/ui, `milk-data` les tables et migrations, `milk-services` les fichiers, S3 et API, `milk-verify` les essais et la publication.

Les clients qui prennent en charge [l’extension MCP Skills](https://skills.extensions.modelcontextprotocol.io/specification/beta/skills) peuvent les découvrir auprès du serveur. Sinon, l’agent peut appeler `read_guide` avec `{"skill":"milk-design"}`. Les mêmes guides sont distribués en ressources Markdown et par la CLI.

Avec Codex, choisissez soit la connexion directe ci-dessus, soit le plugin privé qui regroupe le serveur et les cinq guides. Depuis un dossier de confiance, avec la CLI Milk installée et `MILK_TOKEN` déjà fourni par le gestionnaire de secrets, exécutez les trois commandes suivantes.

```sh
milk skills --codex .milk/codex --origin https://milk.example.org
codex plugin marketplace add .milk/codex
codex plugin add milk@milk-local
```

Le plugin conserve le nom de la variable d’environnement. Sa valeur reste dans le client. Si la connexion existe déjà, `milk skills --project codex` écrit uniquement les guides sous `.agents/skills/`. Utilisez `--project claude` pour `.claude/skills/`. Les fichiers différents déjà présents sont conservés. Une nouvelle session charge les guides.

Dans une app, choisissez **Copier pour mon agent**. Le texte identifie aussi la révision du brouillon. Collez-le dans votre outil et précisez la modification souhaitée. Milk n’envoie rien à un agent à votre place.

## Demander une application

> Avec Milk, crée une petite application pour suivre le matériel prêté par l’équipe : qui a emprunté quoi, depuis quand, rendu ou non. Publie-la et donne-moi le lien.

L’agent lit d’abord le guide de construction fourni par le serveur. Par défaut, `create_app` et `update_app` préparent un brouillon privé avec sa propre base de test. Pour publier à la création sur demande explicite, indiquez `mode: "publish"`. Utilisez `publish_update` pour mettre l’aperçu en ligne après vérification.

Milk contrôle les fichiers, le schéma et les droits. Ouvrez l’aperçu pour essayer les actions principales avant de partager l’application.

## Outils

| Outil | Effet | Rôle nécessaire |
| --- | --- | --- |
| `read_guide` | Lire le guide de construction et les connecteurs disponibles | membre |
| `list_blocks` | Obtenir les éléments connectés, le registre modifiable, les dépendances, les imports et `registryRevision` | membre |
| `list_exchanges` | Lister les opérations proposées à ce projet et les définitions à reprendre dans `services.imports`. Les autorisations se gèrent dans le [Studio](echanges.md). | éditeur ou propriétaire |
| `list_integrations` | Découvrir les services de l’organisation et les actions disponibles avant de créer une app | membre |
| `list_apps` | Lister les applications accessibles | membre |
| `get_app` | Voir la version en ligne, les aperçus, les tables et les fichiers | lecteur |
| `read_files` | Lire les sources de la version en ligne ou d’un aperçu en cours. Le propriétaire lit aussi les versions précédentes | éditeur |
| `read_data` | Parcourir une table en ligne ou celle du brouillon choisi | éditeur |
| `check_app` | Analyser un projet complet ou les modifications d’une révision et comparer le schéma sans écrire | membre pour une nouvelle app, éditeur pour une app existante |
| `create_app` | Publier en privé ou créer un premier brouillon, depuis des fichiers ou un modèle | membre |
| `update_app` | Préparer un aperçu ou publier avec une version attendue | éditeur pour le brouillon, propriétaire pour la publication |
| `publish_update` | Mettre un aperçu en ligne | propriétaire |
| `rollback_app` | Revenir à une version déjà publiée, sans toucher aux données | propriétaire |
| `share_app` | Ouvrir à l’organisation, ou régler l’accès d’un membre | propriétaire |

`get_app`, `read_files` et `read_data` acceptent `revisionId` pour travailler sur le même brouillon. Avant la première publication, si plusieurs brouillons sont disponibles, `get_app` renvoie `selectionRequired: true`. Demandez lequel examiner et reprenez son identifiant exact. `read_data` accepte `limit` (50 par défaut, 500 au maximum), `offset` (0 au départ), `sort` et `direction`. Si la réponse omet `total`, continuez par pas de `limit` tant que la page est pleine. Une page partielle ou vide marque la fin des résultats.

Pour la version en ligne, les responsables peuvent lire `get_app.jobHealth.sources`.
Comptez les sources avec `expected`, y compris les pauses. Vérifiez le statut
`passed` et le dernier passage automatique de chacune avant d’annoncer la reprise.
Les résultats `jobTests` du brouillon restent indicatifs.

Si l’application est compilée, avec Vite par exemple, l’agent doit envoyer les sources et le dossier produit. Milk ne lance aucune compilation. Pour un projet de ce type, la [CLI](cli.md) est plus pratique.

## Droits et limites

- L’agent agit avec votre compte, dans l’organisation où le jeton a été créé. Il passe par les mêmes contrôles que le portail et n’obtient aucun droit supplémentaire.
- Un jeton dure 30 jours. Révoquez-le dans **Jetons CLI** pour couper l’accès immédiatement.
- Les sources et les données d’une application ont été écrites par d’autres personnes. Milk les signale à l’agent comme des données, mais gardez l’approbation manuelle des outils qui publient ou partagent.
- Milk refuse un fichier qui contient un secret reconnaissable ou le jeton de la connexion.
- Une requête est limitée à 12 Mio. Au-delà, utilisez la CLI.

Le serveur accepte les révisions `2026-07-28`, `2025-11-25` et `2025-06-18` du protocole. Il ne garde aucune session entre deux requêtes.

## Vérifier et choisir le moment de publication

Pour reprendre un brouillon, lisez `get_app` en donnant `slug` et `revisionId`. Passez cette révision comme `basedOn` avec les mêmes `edits` ou `files` à `check_app` puis `update_app`. Donnez aussi `expectedVersion` à `update_app`. Un rapport `migration` explique les ajouts, les réactivations et les incompatibilités. Consultez `storageSetup` pour les réglages qui nécessitent le propriétaire.

Pour ajouter des composants, passez `blocks` et `registryRevision` de `list_blocks` aux deux appels. Les fichiers personnalisés sont conservés. Pour un modèle, créez d’abord le brouillon puis modifiez-le. Essayez `{"template":"dossiers","slug":"mes-dossiers"}` avec `create_app` et suivez le [guide des fiches dynamiques](front.md).

Utilisez `check_app` avec `slug` et les fichiers complets pour obtenir
`codeValid`, `canPublish` et les diagnostics localisés sans réserver d’adresse.
Un projet correct peut attendre une autorisation. Ouvrez la révision avec
`get_app` et transmettez le lien `review.actions[].approvalUrl` à
l’administrateur. Une approbation autorise le projet pour cette action.
Vérifiez aussi les réponses de test dans `milk/fixtures.json`. Les
horodatages d’ouverture, de chargement du SDK et d’appel réussi indiquent
un usage de l’aperçu. Vérifiez le parcours métier avant de publier.
Pour un tableau Stripe, appeler `list_integrations`, puis `create_app` avec
`{"slug":"treso","template":"tresorerie","balanceAction":"stripe_solde"}`.
Ajouter `slackAction` uniquement si un partage Slack est souhaité. Employer
le nom d’une action Slack disponible. La création impose un brouillon.
Faire approuver chaque accès avant de publier, puis demander au propriétaire
d’activer **matin** dans Studio. Le relevé est automatique, l’envoi reste manuel.

`create_app` utilise désormais `mode: "draft"` par défaut. La version 0 n’a aucune activation et
aucune base de production. Corrigez un brouillon avec `update_app`, vérifiez
le lien et consultez `get_app` pour voir les contrôles et les erreurs du
navigateur. Un brouillon peut contenir des erreurs bloquantes. La publication
les refuse. Si plusieurs brouillons précèdent la première publication,
indiquez précisément la révision examinée dans `basedOn`. Les automatisations
qui publiaient dès la création doivent fournir `mode: "publish"`. Une demande explicite du propriétaire
permet de publier directement avec `update_app`, `mode: "publish"` et
`expectedVersion` égal à la version observée dans `get_app`.

### Publication et tâches

Avec `create_app` ou `update_app` en mode `publish`, et avec `publish_update`,
`schedulePolicy` vaut `auto` par défaut. Les nouveaux relevés et ceux dont
la définition change démarrent à la prochaine échéance. Une suspension
existante reste en vigueur. Passez `paused` pour différer la planification.
Réservez `confirm-post` au cas où le propriétaire a examiné et accepté
l’effet des POST des tâches nouvelles ou modifiées. L’activation d’une mise
à jour de lignes existantes reste manuelle. Lisez `schedules` dans le
résultat et contrôlez les prochaines échéances dans `get_app`.
