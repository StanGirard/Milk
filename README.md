# Milk

**Créez une application interne sur votre ordinateur. Partagez-la avec votre équipe à une adresse qui reste la même.**

Un lundi, vous publiez un tableau de suivi. Le mardi, une collègue récupère les sources depuis Milk, ajoute un filtre avec son agent local et vous envoie un aperçu. Vous l’essayez, puis vous mettez la nouvelle version en ligne. Chacun retrouve ses données et ses accès.

[Publier ma première application](docs/quickstart.md) · [Héberger Milk](docs/quickstart.md#héberger-milk) · [Travailler avec un agent](docs/agent.md)

## Partir d’une page

Avec une invitation, Node.js 22.x dès 22.22 ou 24.x et npm, remplacez `https://milk.example.org` par l’origine de votre instance. Dans le menu de votre compte, créez un **jeton CLI**. Collez-le à l’invite masquée de `milk login`.

```sh
npm install -g https://milk.example.org/downloads/milk-cli.tgz
milk login https://milk.example.org
```

Choisissez un identifiant disponible. Depuis le dossier parent, créez le projet puis ouvrez `web/index.html` dans votre éditeur.

```sh
milk init mon-app
cd mon-app
```

Modifiez le titre et ouvrez le fichier dans votre navigateur. Exécutez la première commande et vérifiez les listes de fichiers. La seconde publie la page.

```sh
milk deploy --dry-run --json
milk deploy --json
```

Ouvrez l’adresse indiquée dans `url`. **Vous seul avez accès à cette première version.** Dans **Studio → Accès**, choisissez les membres qui pourront utiliser l’application ou en proposer une nouvelle version.

## Trois projets à reprendre

| Projet | À essayer | Données |
| --- | --- | --- |
| [Point du matin](examples/point-du-matin/) | Passer du journal au tableau des appels d’offres | Notes personnelles, Crispy facultatif et exemples fictifs |
| [Pistes](examples/pistes/) | Comparer deux affiches de festival et voter | Choix visibles par l’équipe |
| [Signal](examples/signal/) | Explorer 48 heures de houle et annoter un relevé | Mesures fictives et journal collectif |

Les [trois exemples](docs/pilots.md) sont fournis en source. Pour composer votre propre interface, explorez les [huit blocs du registre](docs/registry.md) et leur utilitaire d’échéances sur `https://milk.example.org/registry/`.

## Ce que fait Milk

Milk héberge des fichiers statiques et fournit l’identité, les tables PostgreSQL et les connexions personnelles facultatives via le [SDK navigateur](docs/sdk.md). Vous gardez votre éditeur, votre agent et la compilation sur votre machine. Le serveur n’exécute ni agent de programmation ni code serveur fourni par les applications.

- **Créer et réviser** · [Guide et tests locaux](docs/quickstart.md) · [CLI](docs/cli.md) · [Studio](docs/studio.md)
- **Intégrer** · [Contrat](docs/contract.md) · [Données](docs/data.md) · [Connecteurs](docs/connections.md)
- **Exploiter** · [Installation et sauvegardes](docs/operations.md) · [Vérification du serveur](docs/server.md) · [Dépendances et licences](docs/open-source.md)

[![Mes applications dans Milk avec Point du matin épinglé, Pistes et Signal](docs/images/milk.png)](docs/images/milk.png)

[Licence MIT](LICENSE) · Code original de Milk et [blocs](examples/registry/LICENSE)
