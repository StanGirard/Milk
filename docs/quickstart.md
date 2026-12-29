# De votre première page à une mise à jour

Un navigateur suffit pour rejoindre une équipe et utiliser ses applications. Sur une instance ouverte, **Créer mon organisation** donne accès à un espace indépendant. Vous pouvez aussi ouvrir une invitation et choisir **J’ai déjà un compte Milk** pour rejoindre une autre équipe. La liste en haut de la page permet de créer, sélectionner ou renommer une organisation.

Depuis **Mes applications**, choisissez un modèle et une adresse libre. **Version privée → Créer et ouvrir** vous donne une application qui conserve déjà vos données. **Brouillon → Créer le brouillon** réserve l’adresse et ouvre une base de test. Retrouvez les sources dans **Studio → Code**.

Pour travailler avec un agent, ouvrez **Dossiers**, créez un brouillon puis choisissez **Copier pour mon agent**. Ajoutez votre demande dans l’outil connecté. Le [parcours Dossiers](front.md) relie une liste, des fiches dynamiques et des documents personnels. Les [guides MCP](mcp.md) accompagnent chaque étape.

Pour installer votre propre serveur, commencez par [Héberger Milk](#héberger-milk).

## Rejoindre l’équipe

Ouvrez le lien privé à usage unique dans les 24 heures. Utilisez l’adresse invitée et choisissez votre mot de passe. Lors des visites suivantes, connectez-vous sur `/login`. La page **Applications** affiche vos accès. Épinglez une carte pour la retrouver dans **Épinglées**. Si la liste est vide, demandez au propriétaire de vous ajouter dans **Studio → Accès**.

## Essayer un tableau de bord sans terminal

1. Créez un **Brouillon** à partir de **Comptoir**. Dans **Vue d’ensemble**, changez de période et sélectionnez une journée ou un canal de vente pour retrouver les opérations correspondantes.
2. Enregistrez une **Nouvelle vente** fictive. Les exemples restent séparés de votre saisie. Choisissez **Préparer le bilan**, relisez les chiffres puis **Simuler l’envoi**. Aucun destinataire n’est contacté.
3. Dans **Studio → Versions**, lisez les contrôles du brouillon. Choisissez **Publier** pour ouvrir la version privée. La première base en ligne démarre vide. Les ventes d’essai, les fichiers de test et les exemples ne sont pas copiés.
4. Dans **Studio → Services**, utilisez un expéditeur d’équipe ou renseignez une clé Resend réservée à l’application. Choisissez le domaine vérifié et l’adresse d’envoi. Avec une clé limitée à l’envoi, saisissez le domaine vous-même. Avec votre propre clé, gardez **Membres ayant accès à l’app** pour les bilans internes. **M’envoyer un test** envoie un vrai message à votre adresse.
5. Ajoutez une vente à la version publiée. **Préparer le bilan → M’envoyer le bilan** vous envoie les totaux affichés. Dans **Studio → Tâches**, vérifiez le fuseau et activez `releve` pour enregistrer les cumuls chaque matin à 6 h, heure de Paris. Cette tâche écrit dans la table `releves`. L’envoi du bilan reste manuel.

Pour ouvrir Comptoir à des invités, lisez les [conditions d’accès par e-mail](services.md#guest-access) avant d’autoriser les envois externes. Le domaine d’expédition Resend et [l’adresse web de l’application](domains.md) se règlent séparément.

## Suivre le solde Stripe sans terminal

1. Dans **Mes applications**, choisissez **Trésorerie**. Indiquez une adresse et choisissez la lecture de solde. Vous pouvez aussi ouvrir le brouillon avant d’avoir connecté Stripe. Gardez **Copie manuelle** pour le bilan ou sélectionnez une opération Slack disponible.
2. Essayez la courbe et le bilan de démonstration. Les données sont fictives. Ouvrez **Studio → Connexions** pour connecter Stripe au projet ou faites approuver sa lecture du solde dans **Connexions**. Vérifiez le compte marchand et, pour Slack, le canal de destination.
3. Publiez le brouillon. Dans **Studio → Tâches**, exécutez **matin** une fois, contrôlez le solde disponible en euros et activez le relevé de 8 h à Paris. Les relevés sont réservés aux membres internes ayant accès au projet.
4. Si le relevé manque, le tableau conserve la date et le dernier solde connu. Consultez le journal dans **Tâches**. Avant de partager, relisez le bilan et vérifiez sa date. Si Slack ne confirme pas l’envoi, vérifiez le canal avant de recommencer.

Pour réserver un expéditeur Resend ou un bucket S3 à cette application, choisissez **Connexions → Accès des projets → Sur sélection**. Cochez le projet et enregistrez. Son propriétaire pourra ensuite le relier dans **Studio → Services**.

## Créer un projet

Installez Node.js 22.x dès 22.22 ou 24.x, avec npm et un répertoire global accessible en écriture. Remplacez partout `https://milk.example.org` par l’origine de votre serveur de confiance, sans chemin ni barre finale. Pour le serveur installé avec [le guide d’hébergement](#héberger-milk) sur votre machine, utilisez `http://localhost:3000`. Le portail de développement utilise son propre port.

```sh
npm install -g https://milk.example.org/downloads/milk-cli.tgz
milk --version
```

Pour développer en local, prévoyez Docker Engine 28+ ou Docker Desktop avec un moteur Linux local, un socket Unix et Compose v2.24+. Aucun compte distant ni jeton de publication n’est nécessaire. Depuis le dossier parent, choisissez un identifiant libre en minuscules.

```sh
milk init mon-app
cd mon-app
milk dev
```

Le premier démarrage télécharge les images Docker et peut prendre plusieurs minutes. `milk guide` affiche les règles de construction d’une application, reprises dans le fichier `AGENTS.md` du projet pour votre agent. Chaque erreur indique la commande ou le fichier à corriger.

### Tester et synchroniser

1. Ouvrez le lien `url` affiché par `milk dev`, par exemple `http://localhost:49152/apps/mon-app`. Gardez le port choisi par la CLI.
2. Sur le portail local, connectez-vous avec `dev@example.test`. Ouvrez le fichier privé indiqué par `passwordFile` dans un éditeur local pour y lire le mot de passe. Après connexion, vous arrivez dans l’application. Ouvrez `studio` dans le même navigateur pour consulter les données et les versions.
3. Dans `web/index.html`, remplacez « Bienvenue chez vous. » par « Revue du lundi ». Relancez `milk dev` depuis le dossier de `milk.yaml` pour synchroniser vos changements, puis actualisez la page. Vérifiez le titre sur grand écran et en vue mobile dans le navigateur.
4. Lancez `milk stop` dans ce même dossier pour arrêter les services du projet. Relancez `milk dev` pour retrouver vos données et vos identifiants locaux.

Pour un projet existant sans manifeste, lancez `milk init` à sa racine. Avec Vite, la commande choisit `frontend: dist`. Ajoutez `base: "./"` dans `vite.config`, compilez puis synchronisez avec `milk dev`. Pour un site statique, déplacez `index.html` et ses fichiers dans `web/` avant `milk init`. Lancez ensuite `milk deploy --dry-run --json` et corrigez les `warnings`, par exemple un script chargé depuis un CDN ou une page qui utilise `localStorage`. Le [guide du SDK](sdk.md#what-a-page-cannot-do) donne les solutions de remplacement.

Pour les applications utilisant le [SDK](sdk.md), testez les états vide et déconnecté, puis la persistance après actualisation. Les connexions externes sont simulées. Le [guide de développement](development.md) détaille les ports, le stockage par projet et les données fictives.

## Publier et partager

Ouvrez le portail de votre équipe à l’adresse `https://milk.example.org` et connectez-vous avec votre compte membre. Cliquez sur votre nom → **Jetons CLI → Nouveau jeton**. Nommez cet appareil, cliquez sur **Créer le jeton** puis copiez la valeur affichée une seule fois. Collez-la uniquement à l’invite masquée de cette commande.

```sh
milk login https://milk.example.org
```

Dans le projet compilé, lancez `milk check --json`. Examinez `diagnostics` et corrigez les erreurs signalées avec le fichier et la ligne. Pour faire échouer la vérification dès le premier avertissement en intégration continue, utilisez `milk check --strict --json`. Contrôlez ensuite hors ligne les listes `source` (fichiers récupérables) et `assets` (site servi). Corrigez les `warnings`. Vérifiez les omissions (`excluded`, `notIncluded` et `skippedBinaryAssets`), les fichiers nécessaires à la reconstruction et l’absence de secrets. La [CLI](cli.md) détaille la sélection et les limites. Pour fixer explicitement la destination d’un nouveau projet, utilisez `milk link https://milk.example.org`.

```sh
milk deploy --dry-run --json
```

Utilisez `milk deploy --draft --json` pour essayer la version avant publication. Ouvrez `url`, vérifiez les données et les erreurs remontées dans **Studio → Versions**, puis publiez le brouillon choisi. Si vous voulez mettre immédiatement en ligne vos fichiers locaux, utilisez `milk deploy --publish --json`. La v1 est privée. Le jeu de données `seed` ne remplit que la base locale et les aperçus.

1. Pour une nouvelle personne, un administrateur choisit **Équipe → Inviter**, saisit son adresse et crée un lien valable 24 heures. Il peut le copier ou choisir **Envoyer par e-mail** si la [messagerie](identity.md) est configurée. **Équipe → Invitations** permet de révoquer un lien avant son utilisation.
2. Après inscription, le propriétaire choisit **Studio → Accès**, le membre et son rôle, puis **Appliquer** et confirme. **Lecteur** permet d’utiliser la version en ligne, y compris de saisir des données. **Éditeur** permet aussi de récupérer le code et de proposer un aperçu.
3. Pour ouvrir l’application à tous les membres actifs, activez **Toute l’organisation**. En désactivant cette option, vous conservez les droits individuels.
4. Partagez l’adresse de l’application. Le lien et le statut d’administrateur ne suffisent pas pour ouvrir l’application. Les tables `personal` isolent les lignes de chacun. Les tables `team` sont partagées entre les membres de l’application.

## Reprendre et réviser

Pour reprendre un brouillon précis, choisissez **Studio → Versions → Reprendre ce brouillon avec un agent**. Copiez la commande avec l’URL complète de l’aperçu. Elle s’applique uniquement à un brouillon encore valable.

Pour repartir de la version publiée, copiez la commande de **Studio → Code**. Exemple pour la v1 dans un répertoire neuf depuis le dossier parent.

```sh
milk checkout https://milk.example.org/apps/mon-app --into mon-app-v1
cd mon-app-v1
milk types
```

Inspectez les sources avant toute exécution. Changez le titre en « Revue du mardi », reconstruisez si nécessaire et relancez `milk dev` pour tester la nouvelle page. Après contrôle du premier résultat, envoyez la proposition.

```sh
milk check --json
milk deploy --dry-run --json
milk deploy --draft --json
```

Ouvrez `url` avec un compte éditeur ou propriétaire. L’aperçu utilise des données isolées. Les connecteurs y utilisent des réponses fictives autorisées de `milk/fixtures.json` ou refusent l’appel. Examinez `changes` et retrouvez le détail dans **Studio → Versions**, notamment les colonnes et les opérations autorisées.

Seul le propriétaire peut activer la proposition depuis un projet lié à la version courante. Remplacez `ID_APERCU` par le `revisionId` de l’aperçu.

```sh
milk promote ID_APERCU --json
```

Vérifiez le nouveau titre à l’adresse stable. Pour revenir à la première publication, utilisez son identifiant de révision, distinct du numéro de version. `milk status --json` liste les identifiants, leur état et la version en ligne.

```sh
milk rollback ID_V1 --json
```

Ce retour conserve les données et les membres actuels. Les autorisations des connecteurs reviennent à celles de la révision choisie. Ces commandes ne réécrivent pas vos sources locales. En cas de conflit ou de `needsCheckout: true`, récupérez la version active dans un autre dossier et reportez vos modifications.

## Fermer les accès

- **Mon compte → Se déconnecter** ferme la session du navigateur. Dans **Jetons CLI**, choisissez **Révoquer** pour couper un terminal. Un jeton expire après 30 jours.
- **Mot de passe oublié ?** envoie un lien de récupération si la messagerie est configurée. Pour un compte Google, la récupération se fait chez Google.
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
