# Milk

**Créez une application interne sur votre ordinateur. Partagez-la avec votre équipe à une adresse qui reste la même.**

Un lundi, vous publiez un tableau de suivi. Le mardi, une collègue récupère les sources depuis Milk, ajoute un filtre avec son agent local et vous envoie un aperçu. Vous l’essayez, puis vous mettez la nouvelle version en ligne. Chacun retrouve ses données et ses accès.

[Publier ma première application](docs/quickstart.md) · [Héberger Milk](docs/quickstart.md#héberger-milk) · [Travailler avec un agent](docs/agent.md)

## Démarrer depuis le portail

Sur une instance qui accepte les inscriptions, ouvrez **Créer mon organisation**. Une invitation vous permet aussi de rejoindre une équipe avec votre compte existant. Sélectionnez une organisation en haut de la page, puis un modèle dans **Mes applications**. Chaque copie est privée et possède ses propres données. Retrouvez son code dans **Studio → Code**.

Le portail, Studio, le SDK et les outils d’exploitation font partie de la distribution MIT. Les mêmes fonctions sont disponibles sur une instance auto-hébergée. L’administrateur peut ouvrir les inscriptions, configurer [Google et les e-mails](docs/identity.md) et raccorder [des sous-domaines](docs/domains.md). Les services externes restent facultatifs.

## Développer en local

Prévoyez Node.js 22.x dès 22.22 ou 24.x, npm et [Docker local avec Compose v2.24+](docs/development.md). Remplacez `https://milk.example.org` par l’origine de votre instance de confiance. Depuis le dossier parent, lancez votre première application sans jeton de publication.

```sh
npm install -g https://milk.example.org/downloads/milk-cli.tgz
milk init mon-app
cd mon-app
milk dev
```

Ouvrez le lien `url` affiché par la CLI. Connectez-vous au portail local avec `dev@example.test` et le mot de passe du fichier privé indiqué par `passwordFile`. Le lien `studio` ouvre les données et les versions du projet.

Modifiez le titre dans `web/index.html`, relancez `milk dev` pour synchroniser la page et actualisez le navigateur. À la fin, `milk stop` arrête les services du projet et conserve vos données.

## Publier sur votre instance

Ouvrez le portail de votre équipe à l’adresse `https://milk.example.org` et connectez-vous avec votre compte membre. Dans **Jetons CLI**, créez un jeton et collez-le à l’invite masquée de `milk login`.

```sh
milk login https://milk.example.org
```

Vérifiez les listes de fichiers avec la première commande avant de publier avec la seconde.

```sh
milk deploy --dry-run --json
milk deploy --json
```

Ouvrez l’adresse indiquée dans `url`. **Vous seul avez accès à cette première version.** Dans **Studio → Accès**, choisissez les membres qui pourront utiliser l’application ou en proposer une nouvelle version. Pour donner accès à tous les membres actifs en une seule fois, activez **Toute l’organisation**. La session Milk suit le membre dans les applications auxquelles il a accès.

## Trois projets à reprendre

| Projet | À essayer | Données |
| --- | --- | --- |
| [Point du matin](examples/point-du-matin/) | Passer du journal au tableau des appels d’offres | Notes personnelles, Crispy facultatif et exemples fictifs |
| [Pistes](examples/pistes/) | Comparer deux affiches de festival et voter | Choix visibles par l’équipe |
| [Signal](examples/signal/) | Explorer 48 heures de houle et annoter un relevé | Mesures fictives et journal collectif |

Les [trois exemples](docs/pilots.md) sont fournis en source. Pour composer votre propre interface, explorez les [huit blocs du registre](docs/registry.md) et leur utilitaire d’échéances sur `https://milk.example.org/registry/`.

## Ce que fait Milk

Milk héberge des fichiers statiques et fournit l’identité, les tables PostgreSQL et les connexions personnelles facultatives via le [SDK navigateur](docs/sdk.md). Vous gardez votre éditeur, votre agent et la compilation sur votre machine. Le serveur n’exécute ni agent de programmation ni code serveur fourni par les applications.

- **Créer avec un agent** · [Serveur MCP](docs/mcp.md) · [Agent local](docs/agent.md)
- **Créer et réviser** · [Guide et tests locaux](docs/quickstart.md) · [CLI](docs/cli.md) · [Studio](docs/studio.md)
- **Administrer** · [Organisations](docs/organizations.md) · [Connexion et invitations](docs/identity.md) · [Domaines](docs/domains.md)
- **Intégrer** · [Contrat](docs/contract.md) · [Données](docs/data.md) · [Connecteurs](docs/connections.md)
- **Exploiter** · [Installation et sauvegardes](docs/operations.md) · [Vérification du serveur](docs/server.md) · [Dépendances et licences](docs/open-source.md)

[![Mes applications dans Milk avec Point du matin épinglé, Pistes et Signal](docs/images/milk.png)](docs/images/milk.png)

[Licence MIT](LICENSE) · Code original de Milk et [blocs](examples/registry/LICENSE)
