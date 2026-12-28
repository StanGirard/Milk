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

## Demander une application

> Avec Milk, crée une petite application pour suivre le matériel prêté par l’équipe : qui a emprunté quoi, depuis quand, rendu ou non. Publie-la et donne-moi le lien.

L’agent lit d’abord le guide de construction fourni par le serveur. Par défaut, `create_app` et `update_app` préparent un brouillon privé avec sa propre base de test. Pour publier à la création sur demande explicite, indiquez `mode: "publish"`. Utilisez `publish_update` pour mettre l’aperçu en ligne après vérification.

Milk contrôle les fichiers, le schéma et les droits. Ouvrez l’aperçu pour essayer les actions principales avant de partager l’application.

## Outils

| Outil | Effet | Rôle nécessaire |
| --- | --- | --- |
| `read_guide` | Lire le guide de construction et les connecteurs disponibles | membre |
| `list_exchanges` | Lister les opérations proposées à ce projet et les définitions à reprendre dans `services.imports`. Les autorisations se gèrent dans le [Studio](echanges.md). | éditeur ou propriétaire |
| `list_integrations` | Découvrir les services de l’organisation et les actions disponibles avant de créer une app | membre |
| `list_apps` | Lister les applications accessibles | membre |
| `get_app` | Voir la version en ligne, les aperçus, les tables et les fichiers | lecteur |
| `read_files` | Lire les sources de la version en ligne ou d’un aperçu en cours. Le propriétaire lit aussi les versions précédentes | éditeur |
| `read_data` | Parcourir une table en ligne ou celle du brouillon choisi | éditeur |
| `check_app` | Analyser un projet sans l’enregistrer | membre |
| `create_app` | Publier en privé ou créer un premier brouillon, depuis des fichiers ou un modèle | membre |
| `update_app` | Préparer un aperçu ou publier avec une version attendue | éditeur pour le brouillon, propriétaire pour la publication |
| `publish_update` | Mettre un aperçu en ligne | propriétaire |
| `rollback_app` | Revenir à une version déjà publiée, sans toucher aux données | propriétaire |
| `share_app` | Ouvrir à l’organisation, ou régler l’accès d’un membre | propriétaire |

`get_app`, `read_files` et `read_data` acceptent `revisionId` pour travailler sur le même brouillon. `read_data` accepte `limit` (50 par défaut, 500 au maximum), `offset` (0 au départ), `sort` et `direction`. Si la réponse omet `total`, continuez par pas de `limit` tant que la page est pleine. Une page partielle ou vide marque la fin des résultats.

Si l’application est compilée, avec Vite par exemple, l’agent doit envoyer les sources et le dossier produit. Milk ne lance aucune compilation. Pour un projet de ce type, la [CLI](cli.md) est plus pratique.

## Droits et limites

- L’agent agit avec votre compte, dans l’organisation où le jeton a été créé. Il passe par les mêmes contrôles que le portail et n’obtient aucun droit supplémentaire.
- Un jeton dure 30 jours. Révoquez-le dans **Jetons CLI** pour couper l’accès immédiatement.
- Les sources et les données d’une application ont été écrites par d’autres personnes. Milk les signale à l’agent comme des données, mais gardez l’approbation manuelle des outils qui publient ou partagent.
- Milk refuse un fichier qui contient un secret reconnaissable ou le jeton de la connexion.
- Une requête est limitée à 12 Mio. Au-delà, utilisez la CLI.

Le serveur accepte les révisions `2026-07-28`, `2025-11-25` et `2025-06-18` du protocole. Il ne garde aucune session entre deux requêtes.

## Vérifier et choisir le moment de publication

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
