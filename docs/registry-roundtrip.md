# Vérifier les blocs Milk sans accès au registre

Depuis la racine du dépôt, après la préparation ci-dessous, lancer ce test autonome.

```sh
node scripts/check-registry-roundtrip.mjs
```

## Préparation

Utiliser un compte non privilégié, Node.js 22.22+ (branche 22) ou 24, npm,
les outils PostgreSQL locaux accessibles via `pg_config` ou le PATH,
PostgREST 18 (`postgrest` dans le PATH) et les bibliothèques système de Chromium.
Avec accès au réseau, préparer les dépendances et le cache npm du même utilisateur.

```sh
npm ci
npx playwright install --only-shell chromium
SHADCN_TELEMETRY_DISABLED=1 npx -y shadcn@4.24.1 --version
npm run build
```

On peut ensuite couper l'accès à Internet en conservant la boucle locale.
Le test utilise `npx --offline` et le cache npm standard. Pour un cache personnalisé,
exporter `npm_config_cache` avant la préparation et le test. Relancer la construction
après une modification du serveur, du portail, de la CLI ou du registre.

## Parcours vérifié

1. Le [banc d'installation](../tests/composition/installation.mjs) démarre une
   base temporaire, Milk et PostgREST. Un relais local sur un port distinct
   transmet les requêtes publiques `/r/*.json` à cette instance.
2. `milk init marches --registry <origine-du-relais>` crée le projet.
   Dans ce projet uniquement, le test met `tailwind.baseColor` à `""` pour éviter
   le téléchargement d'une palette externe inutile aux blocs JavaScript et CSS.
   Il exécute les commandes shadcn suivantes avec la télémétrie désactivée.

   ```sh
   npx --offline -y shadcn@4.24.1 search @milk --json
   npx --offline -y shadcn@4.24.1 add @milk/brief @milk/triage --dry-run
   npx --offline -y shadcn@4.24.1 add @milk/brief @milk/triage --yes
   ```

3. Après la copie des cinq fichiers, dont le module partagé `deadlines.js`,
   le test ferme uniquement le relais et vérifie le refus de connexion.
   **Le serveur Milk reste actif.** La [page indépendante](../tests/registry-roundtrip/consumer)
   utilise des marchés fictifs et des imports relatifs. Le test remplace
   « Le Brief » par « Ma revue » dans la copie, construit `web/` depuis `src/`
   et publie la première version avec `milk deploy` sur l'instance temporaire.
4. Après `milk checkout` dans un autre dossier, le test compare les sources
   octet par octet, modifie le titre de la page, supprime le résultat de
   construction récupéré et reconstruit depuis les sources. Il publie un
   aperçu puis active la version 2 avec `milk promote`. Le propriétaire et
   le lecteur gardent leurs rôles. Le lecteur reçoit toujours une réponse 403
   pour la récupération des sources. Aucune connexion externe n'est accordée.
5. Chromium ouvre le portail en tant que lecteur à 1366 × 900 et 390 × 844.
   Toute requête vers le registre ou une autre origine fait échouer le test.
   Dans le cadre isolé, les deux vues affichent les mêmes quatre marchés
   triés, puis les deux urgences. Le filtre par acheteur permet aussi de
   vérifier les listes vides et le retour des résultats.

Le test arrête les services et supprime les projets temporaires. Il indique
dans sa sortie le dossier temporaire contenant les quatre captures du portail.
