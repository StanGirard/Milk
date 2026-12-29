# Milk

[![CI](https://github.com/StanGirard/Milk/actions/workflows/ci.yml/badge.svg)](https://github.com/StanGirard/Milk/actions/workflows/ci.yml)

**Créez des applications internes à partir d’un modèle ou avec votre agent de programmation. Essayez les changements dans un brouillon, reliez vos données et partagez l’app avec votre équipe.**

*In English: Milk is a self-hosted home for the small internal apps your team builds with local coding agents. It serves static frontends behind team sign-in and gives each app versions, access control and PostgreSQL tables. The interface is in French. Operator and contributor guides are in English: [operations](docs/operations.md), [contributing](CONTRIBUTING.md).*

[![Bibliothèque Milk avec Congés, Déjeuner du jeudi et Stock de l’atelier](docs/images/milk.png)](docs/images/milk.png)

Un lundi, vous publiez un tableau de suivi. Le mardi, une collègue récupère les sources depuis Milk, ajoute un filtre avec son agent local et vous envoie un aperçu. Vous l’essayez, puis vous mettez la nouvelle version en ligne. Chacun retrouve ses données et ses accès.

- **Publier** · Commencez par un brouillon privé ou publiez directement. La CLI et le serveur [vérifient le code](docs/contract.md) et signalent les erreurs à l’agent.
- **Partager** · Chaque app démarre en privé avec la connexion Milk. Invitez l’équipe ou rendez le site public en lecture seule. Vous choisissez les colonnes visibles.
- **Gérer les clés** · Ouvrez **Variables et secrets** pour l’organisation ou un projet. Vous pouvez enregistrer une clé seule, puis autoriser un domaine ou des endpoints précis.
- **Actualiser un dashboard** · [Planifiez un relevé d’API toutes les heures](docs/dashboard.md), même quand l’app est fermée.
- **Enregistrer** · Des tables PostgreSQL personnelles ou d’équipe, accessibles depuis le navigateur avec le [SDK](docs/sdk.md).
- **Activer des services** · [Resend, fichiers, images, bucket S3 et tâches planifiées](docs/services.md) depuis le Studio de chaque app.
- **Personnaliser les adresses** · Reliez une [zone DNS](docs/domains.md) à l’organisation, puis attribuez ses sous-domaines aux apps.
- **Reprendre** · Un éditeur récupère le code, le modifie avec son propre agent et propose une nouvelle version.

Milk héberge des fichiers statiques. Le serveur n’exécute ni agent de programmation ni code serveur fourni par les applications.

[milk.thevibecompany.co](https://milk.thevibecompany.co) est l’instance exploitée par The Vibe Company. Elle propose aujourd’hui les mêmes fonctions que ce dépôt, sous licence MIT.

## Essayer sur votre machine

Sur Linux, prévoyez Git, Docker avec Compose v2, Bash, OpenSSL et curl.

```sh
git clone https://github.com/StanGirard/Milk.git
cd Milk
./ops/init
docker compose up -d --build --wait
./ops/invite
```

Ouvrez le lien affiché pour créer le premier compte, puis choisissez un modèle dans **Mes applications**. Si le port 3000 est occupé, commencez par `./ops/init http://localhost:4000`. Pour tout supprimer, **données comprises**, lancez `docker compose down -v`.

## Construire avec votre agent

Dans **Mes applications**, choisissez **Dossiers** puis **Créer le brouillon**. Utilisez **Copier pour mon agent** et collez le texte dans votre agent [connecté à Milk](docs/mcp.md). Demandez-lui d’ajouter un champ. La fiche suit le modèle de données de chaque révision. Vous pouvez aussi [partir d’une page HTML, de Vite ou de React](docs/front.md).

## Créer et publier une application

La CLI se télécharge depuis votre instance. Il faut Node.js 22.x dès 22.22 ou 24.x. Remplacez l’adresse par celle de votre serveur.

```sh
npm install -g http://localhost:3000/downloads/milk-cli.tgz
milk init mon-app
cd mon-app
milk dev
```

`milk dev` ouvre une copie locale avec sa propre base, sans compte distant, avec [Docker et Compose v2.24+](docs/development.md). Modifiez `web/index.html`, relancez `milk dev`, puis publiez avec un jeton créé dans **Jetons CLI**.

```sh
milk login http://localhost:3000
milk check --json
milk deploy --dry-run --json
milk deploy --json
```

La première commande de publication liste les fichiers sans rien envoyer. La seconde renvoie l’adresse de l’application. Le [guide complet](docs/quickstart.md) couvre les aperçus, les retours en arrière et le partage. Pour déléguer ce travail, consultez [Travailler avec un agent](docs/agent.md) ou connectez-le par [MCP](docs/mcp.md).

## Installer pour votre équipe

Sur un serveur Linux, pointez le DNS vers la machine et ouvrez les ports TCP 80 et 443. Caddy obtient le certificat.

```sh
./ops/init https://milk.example.org
docker compose --profile https up -d --build --wait
./ops/invite
```

Le [guide d’exploitation](docs/operations.md) décrit les mises à jour, l’installation sur [Railway](docs/operations.md#standalone-image-and-railway), la [copie chiffrée planifiée](docs/operations.md#scheduled-off-site-copy) et la [restauration](docs/operations.md#restore-to-an-isolated-cluster). Les [inscriptions](docs/operations.md#optional-instance-settings), [Google et les e-mails](docs/identity.md) et les [sous-domaines](docs/domains.md) sont facultatifs.

## Neuf exemples à reprendre

| Projet | À essayer | Données |
| --- | --- | --- |
| [Congés](examples/conges/) | Poser une semaine d’un glissement et voir qui est absent | Absences visibles par l’équipe |
| [Déjeuner du jeudi](examples/dejeuner/) | Voter pour une adresse et en proposer une autre | Adresses et votes de la semaine |
| [Stock de l’atelier](examples/stock/) | Prendre ou remettre une pièce, repérer celles à commander | Pièces et mouvements de l’équipe |
| [Point du matin](examples/point-du-matin/) | Passer du journal au tableau des appels d’offres | Notes personnelles, Crispy facultatif et exemples fictifs |
| [Pistes](examples/pistes/) | Comparer deux affiches de festival et voter | Choix visibles par l’équipe |
| [Comptoir](examples/comptoir/) | Suivre les ventes et comparer deux périodes en direct | Journal filtrable, bilan Resend et relevé planifié |
| [Trésorerie](examples/tresorerie/) | Suivre le solde Stripe disponible en euros | Relevé à 8 h, historique interne et bilan à relire avant envoi sur Slack |
| [Dossiers](examples/dossiers/) | Ouvrir une fiche et joindre un document | Modèle TypeScript, champs dynamiques et stockage personnel |
| [Signal](examples/signal/) | Explorer 48 heures de houle et annoter un relevé | Mesures fictives et journal collectif |

Les trois premiers et Comptoir s’essaient sans compte sur la [page d’accueil](https://milk.thevibecompany.co). Ces [exemples](docs/pilots.md) sont aussi les modèles du portail. Pour composer votre propre interface, explorez les [treize entrées du registre](docs/registry.md), servies par votre instance sur `/registry/`.

## Documentation

- **Créer avec un agent** · [Composants et schéma en code](docs/front.md) · [Serveur MCP](docs/mcp.md) · [Agent local](docs/agent.md)
- **Modifier dans Milk** · [Éditeur visuel](docs/editeur.md) · [Données et tâches](docs/edition-donnees.md) · [Échanges entre applications](docs/echanges.md)
- **Créer et réviser** · [Prise en main](docs/quickstart.md) · [CLI](docs/cli.md) · [Studio](docs/studio.md)
- **Administrer** · [Organisations](docs/organizations.md) · [Connexion et invitations](docs/identity.md) · [Domaines](docs/domains.md)
- **Intégrer** · [Contrat](docs/contract.md) · [Données](docs/data.md) · [Connecteurs](docs/connections.md)
- **Exploiter** · [Installation et sauvegardes](docs/operations.md) · [Serveur](docs/server.md) · [Dépendances et licences](docs/open-source.md)
- **Contribuer** · [Guide](CONTRIBUTING.md) · [Vérifications](docs/verification.md) · [Signaler une faille](SECURITY.md)

[Licence MIT](LICENSE) · Code original de Milk et [blocs](examples/registry/LICENSE)
