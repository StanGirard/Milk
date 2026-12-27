# De votre première page à une mise à jour

Vous avez reçu une invitation ? Un navigateur suffit pour utiliser une application.
Pour installer votre propre serveur, commencez par [Héberger Milk](#héberger-milk).

## Rejoindre l’équipe

Ouvrez le lien privé à usage unique dans les 24 heures. Utilisez l’adresse invitée et choisissez votre mot de passe. Lors des visites suivantes, connectez-vous sur `/login`. La page **Applications** affiche vos accès. Épinglez une carte pour la retrouver dans **Épinglées**. Si la liste est vide, demandez au propriétaire de vous ajouter dans **Studio → Accès**.

## Créer un projet

Installez Node.js 22.x dès 22.22 ou 24.x, avec npm et un répertoire global accessible en écriture. Remplacez partout `https://milk.example.org` par l’origine de votre serveur de confiance, sans chemin ni barre finale. Pour l’installation locale ci-dessous, utilisez `http://localhost:3000`.

```sh
npm install -g https://milk.example.org/downloads/milk-cli.tgz
milk --version
```

Dans le portail, cliquez sur votre nom → **Jetons CLI → Nouveau jeton**. Nommez cet appareil, cliquez sur **Créer le jeton** puis copiez la valeur affichée une seule fois. Collez-la uniquement à l’invite masquée de cette commande.

```sh
milk login https://milk.example.org
```

Depuis le dossier parent, choisissez un identifiant libre en minuscules. Les commandes d’installation, de connexion et de création sont aussi disponibles dans **Publier une application** ou sur la page d’accueil vide.

```sh
milk init mon-app
cd mon-app
```

Dans `web/index.html`, remplacez « Bienvenue chez vous. » par « Revue du lundi ». Ouvrez le fichier dans un navigateur et vérifiez le titre, aussi sur écran étroit. Cette page est autonome. Pour partir d’un projet existant, lancez `milk init` à sa racine. Avec Vite, utilisez `milk init --frontend dist`, vérifiez `frontend: dist` dans `milk.yaml` et configurez `base: "./"`. Compilez vous-même après chaque modification.

### Tester avec les services locaux

Pour une application utilisant le [SDK](sdk.md), l’ouverture du fichier seul ne suffit pas. Depuis le dossier contenant `milk.yaml`, lancez `milk types` après une modification du schéma ou des connexions, puis reconstruisez le frontend si nécessaire.

Si `milk --help` propose `stop`, votre CLI inclut un environnement local. Prévoyez Docker local sur socket Unix et Compose v2.

1. Lancez `milk dev` dans le dossier du projet. La commande choisit un port sur localhost.
2. Ouvrez l’adresse `login`. Connectez-vous avec le compte de démonstration `email` et le mot de passe du fichier privé indiqué par `passwordFile`, puis ouvrez `url`.
3. Relancez `milk dev` pour synchroniser vos modifications. Testez les états vide et déconnecté, puis la persistance après actualisation. Les connexions externes sont simulées.
4. Lancez `milk stop` dans ce même dossier pour arrêter les services en conservant les données.

Si la CLI renvoie `DEV_UNAVAILABLE`, cette distribution ne fournit pas cet environnement. Utilisez une instance Compose locale distincte avec des données fictives et suivez les étapes de publication ci-dessous sur cette instance.

## Publier et partager

Dans le projet, contrôlez hors ligne les listes `source` (fichiers récupérables) et `assets` (site servi). Vérifiez les omissions `skippedBinaryAssets`, les fichiers nécessaires à la reconstruction et l’absence de secrets. La [CLI](cli.md) détaille la sélection et les limites. Pour fixer explicitement la destination d’un nouveau projet, utilisez `milk link https://milk.example.org`.

```sh
milk deploy --dry-run --json
```

Une fois la sélection vérifiée, lancez `milk deploy --json`. Conservez le premier `revisionId` et ouvrez `url`. La v1 est privée.

1. Pour une nouvelle personne, un administrateur choisit **Équipe → Inviter**, saisit son adresse et lui transmet le lien en privé. Milk n’envoie pas de courriel.
2. Après inscription, le propriétaire choisit **Studio → Accès**, le membre et son rôle, puis **Appliquer** et confirme. **Lecteur** permet d’utiliser la version en ligne, y compris de saisir des données. **Éditeur** permet aussi de récupérer le code et de proposer un aperçu.
3. Partagez `stableUrl`. Le lien et le statut d’administrateur ne suffisent pas pour ouvrir l’application. Les tables `personal` isolent les lignes de chacun. Les tables `team` sont partagées entre les membres de l’application.

## Reprendre et réviser

Depuis **Studio → Code**, copiez les commandes de connexion et de récupération. Voici l’exemple pour la v1, depuis le dossier parent, avec un répertoire de destination neuf.

```sh
milk checkout https://milk.example.org/apps/mon-app --into mon-app-v1
cd mon-app-v1
milk types
```

Inspectez les sources avant toute exécution. Changez le titre en « Revue du mardi », reconstruisez si nécessaire et testez. Après contrôle du premier résultat, envoyez la proposition.

```sh
milk deploy --dry-run --json
milk deploy --preview --json
```

Ouvrez `url` avec un compte éditeur ou propriétaire. L’aperçu utilise des données isolées. Les connecteurs y utilisent des réponses fictives autorisées de `milk/fixtures.json` ou refusent l’appel. Examinez `changes` et retrouvez le détail dans **Studio → Versions**, notamment les colonnes et les opérations autorisées.

Seul le propriétaire peut activer la proposition depuis un projet lié à la version courante. Remplacez `ID_APERCU` par le `revisionId` de l’aperçu.

```sh
milk promote ID_APERCU --json
```

Vérifiez le nouveau titre à l’adresse stable. Pour revenir à la première publication, utilisez son identifiant de révision, distinct du numéro de version.

```sh
milk rollback ID_V1 --json
```

Ce retour conserve les données et les membres actuels. Les autorisations des connecteurs reviennent à celles de la révision choisie. Ces commandes ne réécrivent pas vos sources locales. En cas de conflit ou de `needsCheckout: true`, récupérez la version active dans un autre dossier et reportez vos modifications.

## Fermer les accès

- **Mon compte → Se déconnecter** ferme la session du navigateur. Dans **Jetons CLI**, choisissez **Révoquer** pour couper un terminal. Un jeton expire après 30 jours.
- **Changer mon mot de passe** conserve la session courante, ferme les autres et révoque **tous** les jetons CLI. Recréez les jetons nécessaires et relancez `milk login` avec l’origine.
- Dans **Connexions**, chacun peut associer son compte à un connecteur approuvé. **Révoquer** le déconnecte pour toutes ses applications utilisant cette version.

## Héberger Milk

Sur Linux, prévoyez Git, Docker avec Compose v2, Bash, OpenSSL, GNU coreutils et curl. Utilisez un compte privé. Pour une installation neuve sur la machine locale, partez d’un dossier parent vide.

```sh
git clone https://github.com/StanGirard/Milk.git
cd Milk
./ops/init
docker compose config --quiet
docker compose up -d --build --wait
curl -fsS http://localhost:3000/healthz
./ops/invite
```

Pour un domaine, pointez le DNS et ouvrez TCP 80 et 443 **avant** l’installation. Remplacez l’initialisation par `./ops/init https://milk.example.org`, utilisez `docker compose --profile https` pour les commandes Compose et testez `https://milk.example.org/healthz`. Caddy termine TLS. `PUBLIC_ORIGIN` doit correspondre à l’origine visible dans le navigateur.

Attendez un statut HTTP 200. Lancez l’invitation dans un terminal privé sans trace ni enregistrement et ouvrez le lien `/join#token=…` pour créer le premier compte administrateur. Videz ensuite la valeur de `MILK_BOOTSTRAP_TOKEN` dans `.env` avec un éditeur privé et recréez le service avec `docker compose up -d --force-recreate --wait milk`. Gardez le profil HTTPS le cas échéant.

| Emplacement | Contenu |
| --- | --- |
| Poste de l’auteur | Sources dans le projet, origine et version dans `.milk/link.json`. Jetons séparés par origine sous `$XDG_CONFIG_HOME/milk/` ou `~/.config/milk/` (0600). |
| Environnement `milk dev` | État privé sous `~/.milk-dev/` par chemin de projet, base dans son propre volume Docker. |
| Serveur Compose, local ou déployé | `.env` privé (0600) avec secrets aléatoires indépendants. PostgreSQL 18 dans le volume `pgdata18` monté sur `/var/lib/postgresql` conserve comptes, versions, fichiers et données. PostgREST v18.0 reste privé. |
| Base séparée | Sur un serveur autonome, `DATABASE_URL` désigne la base persistante privée. Voir les [droits et paramètres](operations.md). |

Ne versionnez aucun secret. Conservez `MILK_SECRET` séparément sous forme chiffrée pour récupérer les connexions. Avant une mise à jour, arrêtez les écritures et préparez un répertoire parent privé hors du dépôt. Pour la base par défaut, choisissez une destination neuve.

```sh
docker compose stop milk
./ops/backup --compose milk "/secure/backups/milk-$(date -u +%Y%m%dT%H%M%SZ)"
docker compose up -d --wait milk
```

Vérifiez le succès de la sauvegarde. Même en cas d’échec, redémarrez Milk et conservez la dernière copie valide. Chiffrez la copie et [testez la restauration isolée](operations.md#restore-to-an-isolated-cluster). Suivez la [migration](operations.md#move-from-postgresql-17) avant de passer de PostgreSQL 17 à 18.

## Vérifier le dépôt

À la racine, utilisez un compte sans privilèges, Node.js et npm comme ci-dessus, les outils natifs PostgreSQL 18 (`pg_config`, `initdb`, `pg_ctl`, clients), PostgREST v18.0 et `script` du paquet util-linux dans le PATH. Installez le Chromium de Playwright pour le [test de bout en bout](server.md#isolated-smoke-test).

```sh
npm ci
npm run check
npm run build
node --test scripts/smoke.mjs
```
