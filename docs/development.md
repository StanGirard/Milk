# Développer une application Milk en local

Utilisez Node.js 22.22 ou supérieur dans la branche 22.x, ou Node.js 24.x,
avec npm. Prévoyez Docker Engine 28+ ou Docker Desktop avec un moteur
Linux local, un socket Unix et le module Docker Compose v2.24+ avec
`up --wait`. Le premier démarrage télécharge les images et les dépendances
npm verrouillées. Les autres commandes de la [CLI](cli.md) fonctionnent
sans Docker.

## Depuis un clone

Téléchargez `/downloads/milk-cli.tgz` depuis votre instance Milk de confiance.
Installez le fichier local puis placez-vous dans le dossier de l’application,
celui qui contient `milk.yaml`. Aucun clone du serveur, compte distant ou
jeton de publication n’est nécessaire.

```sh
npm install -g ./milk-cli.tgz
cd mon-app
milk dev
```

Pour créer une application à la place, lancez `milk init mon-app` depuis
le dossier parent, puis `cd mon-app` et `milk dev`.

1. Ouvrez le lien `url` affiché, de la forme
   `http://localhost:49152/apps/mon-app`. Utilisez le port indiqué par votre CLI.
2. Sur la page de connexion, utilisez `dev@example.test` et le mot de passe
   du fichier privé indiqué par `passwordFile`. Ouvrez ce fichier dans un
   éditeur local. Gardez son contenu hors des terminaux partagés, conversations
   et dépôts. Une fois connecté, vous accédez directement à l’application.
3. Ouvrez le lien `studio` dans le même navigateur pour examiner les données,
   les versions et les accès. La galerie est disponible sur `/registry/`,
   les composants sur `/r/` et la CLI sur `/downloads/milk-cli.tgz` à la même
   origine locale.

La commande se termine quand les services sont prêts et l’application
chargée. Pour un agent, `milk dev --json` renvoie un objet sur une seule ligne
avec les liens et le chemin du fichier privé. Transmettez les liens et le
chemin à la personne qui se connecte. L’application s’exécute dans le cadre
isolé de Milk. Elle ne reçoit ni mot de passe ni jeton de session.

## Modifier et reprendre

Modifiez la page statique, relancez `milk dev` depuis le même dossier puis
actualisez le navigateur. La CLI génère `milk/client.ts`, vérifie les fichiers
comme pour une publication et compare leur empreinte à la version locale
active. Une modification passe par une prévisualisation puis une activation
locales. Sans modification, la version reste la même.

Pour un projet existant, indiquez dans `frontend` le dossier qui contient
`index.html`. Si ce dossier doit être compilé, lancez `milk types` puis votre
commande de compilation habituelle avant `milk dev`. Avec Vite, utilisez
`base: "./"` et `frontend: dist`. La CLI n’installe aucune dépendance de
l’application et n’exécute aucun de ses scripts. Consultez les
[règles de collecte](cli.md) pour les fichiers binaires.

```sh
milk stop
milk dev
```

`milk stop` arrête uniquement les deux services de ce projet. Le volume
PostgreSQL et les identifiants sont conservés. Après une erreur de démarrage,
vérifiez Docker et l’accès aux images puis relancez `milk dev` dans le même
dossier. Pour une erreur de schéma, conservez les tables, les types et la
visibilité existants et ajoutez les nouveaux champs.

Chaque chemin de projet réel sous le même compte dispose de son propre espace
Compose. Un autre clone, même avec le même nom d’application, a ses propres
données. Le port local est choisi automatiquement, mémorisé et remplacé
s’il est occupé au redémarrage. `milk dev --port 4100` impose un port libre.
En cas de conflit, la commande échoue sans arrêter l’autre processus.
Seul le serveur Milk est publié sur `127.0.0.1`. Utilisez le nom `localhost`
dans le navigateur. Les cookies de session portent un préfixe par port.

## Données de démonstration

La base locale PostgreSQL 18.7 utilise un volume `pgdata18` monté sur
`/var/lib/postgresql`. PostgREST v18.0 reste privé. Le premier provisionnement
de la base de l’application applique le schéma et le jeu de données
`services.database.seed` du [manifeste](contract.md). Les lignes personnelles
appartiennent au développeur local. Les redémarrages et les nouvelles versions
préservent les lignes existantes sans réimporter le jeu initial. Les règles
[d’accès aux données](data.md) restent actives.

Le bandeau **Démo locale · Données fictives** identifie cet environnement.
Pour simuler `crispy@1`, déclarez l’autorisation dans le manifeste et ajoutez
un fichier `milk/fixtures.json` conforme au [contrat des connexions](connections.md).
Par exemple, pour tester une liste vide avec l’alias `crispy`,

```json
{"crispy":{"crispy_find_tenders":{"count":0,"tenders":[]}}}
```

Le résultat est réservé au propriétaire et aux éditeurs. Une opération non
autorisée, une entrée invalide ou un exemple absent produit une erreur.
Aucune requête ne part vers un connecteur réel.

## Isolation et vérification

Les fichiers privés de chaque projet résident dans `~/.milk-dev/<projet>/`
avec un dossier en mode 0700 et des secrets en mode 0600. Conservez ce dossier
avec le volume local. Laissez le compte de développement et son mot de passe
généré inchangés pour les synchronisations. Seules des données fictives doivent
être utilisées. Travaillez avec un moteur Docker local de confiance.
La CLI ignore la cible de publication, les variables de déploiement et le
fichier Compose du clone. Les fichiers applicatifs passent par l’API locale
authentifiée, séparément de la construction de l’image.

Pour vérifier la distribution depuis le dépôt de la plateforme, avec les
outils PostgreSQL, PostgREST 18 et Chromium de Playwright disponibles,
exécutez les commandes suivantes en tant qu’utilisateur non privilégié.

```sh
npm ci
npm run check
npm run build
node --test tests/dev/installed.mjs
```

Ce dernier test installe le paquet dans un dossier temporaire et exécute ses
points d’entrée avec une base native privée. Pour vérifier aussi Docker,
installez `./dist/milk-cli.tgz` puis suivez le parcours depuis un clone,
y compris une modification et un cycle `milk stop` puis `milk dev`.
