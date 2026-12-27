# Code et licences

Le code original de Milk est sous [licence MIT](../LICENSE), © 2026 Milk contributors, y compris les [blocs du registre et leur utilitaire](../examples/registry/LICENSE). Les dépendances, icônes et outils conservent leurs licences et notices propres.

## Reproduire l’inventaire npm

À la racine, avec Node.js 22.x dès 22.22 ou 24.x et npm, choisissez un fichier de sortie hors du dépôt.

```sh
npm ci
node scripts/licenses.mjs > ../milk-licenses.json
node --test scripts/licenses.test.mjs
```

Le [générateur](../scripts/licenses.mjs) lit le [verrou npm](../package-lock.json) sans interroger le registre. Le tableau JSON est trié par chemin d’installation. Il conserve les versions imbriquées et les variantes facultatives des autres plateformes. Chaque objet JSON donne le nom, la version, la source npm et la licence déclarée. `missingLicense` signale une licence absente, `UNLICENSED` ou une référence à un fichier à examiner. Le processus sort alors avec le code 1.

- `devOnly`, `optional` et `devOptional` reprennent les indicateurs npm. L’[image](../Dockerfile) installe les dépendances de production avec `npm ci --omit=dev`, puis retire React et ses types, que npm garde comme dépendance facultative de Better Auth. Tout ce qui sert au portail est déjà compilé dans `dist/web`.
- `bundledIn` identifie les modules qui contribuent au code de la CLI téléchargeable, du portail ou du SDK via des compilations en mémoire avec esbuild et Vite. Une liste vide reste compatible avec une dépendance externe du serveur.
- Le rapport couvre les paquets npm. Les composants système, les dépendances internes des images de base et les outils facultatifs ont leurs propres inventaires. Conservez les fichiers de licence et d’attribution des distributions concernées.

## Suivre les dépendances

`npm audit --omit=dev` interroge le registre npm sur les versions installées par le serveur. [Dependabot](../.github/dependabot.yml) propose chaque semaine les mises à jour npm, Docker et GitHub Actions, regroupées. Une version npm ou une action attend au moins sept jours. L’intégration continue vérifie que chaque paquet verrouillé déclare une licence.

## Dépendances directes et code livré

Les sources sont indiquées par dépôt GitHub. Les versions exactes figurent dans le rapport. Le SDK navigateur fonctionne sans bibliothèque npm embarquée.

| Composant | Auteur ou projet · source | Licence | Usage |
| --- | --- | --- | --- |
| Hono, @hono/node-server | Yusuke Wada · `honojs/hono`, `honojs/node-server` | MIT | Serveur HTTP |
| Better Auth | Bereket Engida · `better-auth/better-auth` | MIT | Comptes et sessions |
| Nodemailer | Andris Reinman et contributeurs · `nodemailer/nodemailer` | MIT-0 | Serveur, envoi SMTP chiffré |
| pg | Brian Carlson · `brianc/node-postgres` | MIT | Serveur, PostgreSQL |
| jose | Filip Skokan · `panva/jose` | MIT | Serveur, jetons et chiffrement |
| Ajv | Evgeny Poberezkin · `ajv-validator/ajv` | MIT | Serveur, validation des connecteurs |
| Undici | Matteo Collina et contributeurs · `nodejs/undici` | MIT | Serveur, appels HTTP |
| Commander | TJ Holowaychuk · `tj/commander.js` | MIT | CLI |
| tar | Isaac Z. Schlueter · `isaacs/node-tar` | BlueOak-1.0.0 | Création de l’archive CLI et extraction de l’environnement local si fourni |
| yaml | Eemeli Aro · `eemeli/yaml` | ISC | Serveur, CLI, portail |
| Zod | Colin McDonnell · `colinhacks/zod` | MIT | Serveur, CLI, portail |
| React, React DOM, Scheduler | Meta et contributeurs · `facebook/react` | MIT | Portail, Scheduler transitif |
| lucide-react | Lucide · `lucide-icons/lucide`, Cole Bemis · `feathericons/feather` | ISC, MIT pour les icônes dérivées de Feather | Portail, voir les deux notices de lucide-react |
| three.js | Ricardo Cabello et contributeurs · `mrdoob/three.js` | MIT | Portail, page d’accueil |
| Bricolage Grotesque, via Fontsource | The Bricolage Grotesque Project Authors · `ateliertriay/bricolage` | OFL-1.1 | Portail, police des titres de la page d’accueil |

## Infrastructure et outillage

| Composant | Auteur ou projet · source | Licence principale | Périmètre |
| --- | --- | --- | --- |
| Node.js | Contributeurs Node.js · `nodejs/node` | MIT | CLI, serveur et compilation, image Node 24 épinglée |
| npm | npm et contributeurs · `npm/cli` | Artistic-2.0 | Installation et scripts |
| PostgreSQL 18 | PostgreSQL Global Development Group · `postgres/postgres` | PostgreSQL | Base séparée |
| PostgREST v18.0 | Contributeurs PostgREST · `PostgREST/postgrest` | MIT | Binaire privé dans l’image Milk |
| Moby, Docker CLI, Compose v2 | Projets Moby et Docker · `moby/moby`, `docker/cli`, `docker/compose` | Apache-2.0 | Hébergement par [Compose](../compose.yaml) |
| Caddy 2 | Matthew Holt et contributeurs · `caddyserver/caddy` | Apache-2.0 | Profil HTTPS facultatif |
| age | Filippo Valsorda et contributeurs · `FiloSottile/age` | BSD-3-Clause | Chiffrement facultatif des sauvegardes |
| rclone | Nick Craig-Wood et contributeurs · `rclone/rclone` | MIT | Copie distante facultative des sauvegardes |
| shadcn | shadcn · `shadcn-ui/ui` | MIT | Copie facultative de blocs |
| esbuild | Evan Wallace · `evanw/esbuild` | MIT | Compilation |
| Vite, @vitejs/plugin-react | Équipe Vite · `vitejs/vite`, `vitejs/vite-plugin-react` | MIT | Compilation du portail |
| TypeScript | Microsoft · `microsoft/TypeScript` | Apache-2.0 | Vérification des types |
| @types/node, pg, react, react-dom et three | DefinitelyTyped · `DefinitelyTyped/DefinitelyTyped` | MIT | Déclarations de types |
| bun-types | Bun · `oven-sh/bun` | MIT | Déclaration SQLite |
| tsx | Hiroki Osame · `privatenumber/tsx` | MIT | Tests TypeScript |
| Playwright et @playwright/test | Microsoft · `microsoft/playwright` | Apache-2.0 | Tests navigateur |

## Notices dans les fichiers distribués

Après `npm run build`, la CLI de `/downloads/milk-cli.tgz`, chaque fichier JavaScript du portail et `/sdk.js` contiennent la licence MIT de Milk en fin de fichier. Les copies du portail et du SDK dans `dev.tgz` conservent ces notices. Le SDK ne contient aucune dépendance npm.

Le [générateur de notices](../scripts/notices.mjs) identifie les modules présents dans chaque fichier à partir des résultats d’esbuild et de Rollup. Il vérifie leurs versions et licences dans l’inventaire npm, puis lit les textes locaux. Les paquets qui partagent un texte identique restent nommés individuellement. La notice de lucide-react inclut les icônes issues de Feather et leur licence MIT.

Si une licence change ou si une nouvelle dépendance entre dans le code distribué, la compilation échoue. Vérifiez le texte complet et ses attributions avant de mettre à jour les empreintes SHA-256 dans le générateur. Après `npm ci`, exécutez ces commandes à la racine du dépôt pour comparer l’inventaire aux fichiers servis et à la CLI installée hors ligne.

```sh
npm run build
node --import tsx --test scripts/notices.test.mjs tests/distribution/notices.mjs
```
