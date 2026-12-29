# Développer une application Milk en local

Utilisez Node.js 22.22 ou supérieur dans la branche 22.x, ou Node.js 24.x,
avec npm. Prévoyez Docker Engine 28+ ou Docker Desktop avec un moteur
Linux local, un socket Unix et le module Docker Compose v2.24+ avec
`up --wait`. Le premier démarrage télécharge les images et les dépendances
npm verrouillées, ce qui peut prendre plusieurs minutes. Les autres commandes
de la [CLI](cli.md) fonctionnent sans Docker. Sous Windows, lancez `milk dev`
et `milk stop` dans WSL 2 avec l’intégration WSL de Docker Desktop.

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
chemin à la personne qui se connecte. Un script de test peut lire ce fichier
et remplir le formulaire de connexion, sans afficher le mot de passe.
L’application s’exécute dans le cadre isolé de Milk. Elle ne reçoit ni mot de
passe ni jeton de session. L’objet contient aussi `warnings` et `excluded`,
avec le même sens que pour `milk deploy --dry-run`.

## Modifier et reprendre

Modifiez la page statique, relancez `milk dev` depuis le même dossier puis
actualisez le navigateur. La CLI génère `milk/client.ts` si l’application
déclare des services ou des connexions. Elle signale les erreurs bloquantes avec
leur emplacement avant le démarrage de Docker. Elle compare ensuite l’empreinte des fichiers à la version locale
active. Une modification passe par une prévisualisation puis une activation
locales. Sans modification, la version reste la même.

Pour un projet existant, indiquez dans `frontend` le dossier qui contient
`index.html`. Si ce dossier doit être compilé, lancez `milk types` puis votre
commande de compilation habituelle avant `milk dev`. Avec Vite, utilisez
`base: "./"` et `frontend: dist`. Le [plugin facultatif](cli.md#vite-and-react) s’occupe des chemins, du SDK, de la génération du client et du contrôle des types. Pour partir de zéro, lancez `milk init mon-app --vite`, `cd mon-app`, `npm install` puis `npm run dev`. La CLI n’installe aucune dépendance de
l’application et n’exécute aucun de ses scripts. Consultez les
[règles de collecte](cli.md) pour les fichiers binaires.

```sh
milk stop
milk dev
```

`milk stop` arrête uniquement les deux services de ce projet. Le volume
PostgreSQL et les identifiants sont conservés.

`milk dev --reset` supprime d’abord la base locale de ce projet, puis applique
le schéma et le jeu de données actuels. Utilisez cette option pour essayer un
autre type de colonne avant la première publication, ou pour recharger un
fichier `seed` modifié. Les données publiées ne sont jamais concernées. Une
fois l’application publiée, conservez les tables, les types et la visibilité
existants et ajoutez les nouveaux champs.

| Erreur | Solution |
|---|---|
| `DOCKER_REQUIRED`, `COMPOSE_REQUIRED` | Installer Docker et le module Compose v2.24+. |
| `DOCKER_NOT_RUNNING` | Démarrer Docker Desktop ou le service `docker`. |
| `DOCKER_PERMISSION` | Autoriser le compte à utiliser Docker, puis ouvrir une nouvelle session. |
| `DOCKER_DOWNLOAD_FAILED` | Vérifier le réseau et le proxy, puis relancer `milk dev`. |
| `LOCAL_ONLY` | Choisir un contexte Docker local ou retirer `DOCKER_HOST`. |
| `PORT_IN_USE` | Retirer `--port` pour laisser Milk choisir un port libre. |
| `INCOMPATIBLE_SCHEMA` | Rétablir le champ nommé dans le message, ou `milk dev --reset` avant publication. |
| `COMPOSE_FAILED` | Lire le journal privé indiqué dans le message. |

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
[d’accès aux données](data.md) restent actives. Le jeu de données remplit aussi
les aperçus. La version en ligne démarre avec des tables vides.

Pour vérifier qu’une table `personal` sépare bien les membres, ouvrez **Équipe →
Inviter** sur le portail local, créez un second compte dans une fenêtre privée
et donnez-lui accès dans **Studio → Accès**.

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

## Essayer les services sans clé

Dans le projet chargé par `milk dev`, `await milk.services.status()`
renvoie `environment: "development"`. Les brouillons créés depuis le Studio
local gardent `environment: "preview"`.

- Avec `services.email: true`, `milk.email.send(...)` valide le message
  et renvoie un reçu avec `simulated: true`. L’expéditeur et le destinataire
  réels ne sont jamais contactés.
- Si le manifeste déclare `services.storage`, la première synchronisation
  active le stockage Milk dans la base locale. Les images, les identifiants
  et les règles de visibilité survivent à une nouvelle version et à
  `milk stop`. Une pause dans le Studio est respectée à la synchronisation
  suivante. `milk dev --reset` efface également les fichiers.
- Testez les écritures programmées sur les tables d’équipe avec
  **Studio → Tâches → Exécuter maintenant**. Les tâches actives dépendent
  du serveur local en marche.
- Le serveur local refuse les opérations réseau vers Resend et S3. Configurez
  vos clés sur l’instance de déploiement. Gardez-les hors des fichiers de l’app.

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
