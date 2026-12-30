# Actualiser un dashboard toutes les heures

Milk peut relever les données d’une API en arrière-plan, même quand
personne ne consulte le dashboard. Le serveur range chaque relevé réussi
dans une table interne. L’application affiche le dernier relevé et sa date.
Un échec laisse les chiffres précédents en place.

## Préparer la clé

1. Dans **Variables et secrets**, choisissez **Ajouter un secret**. Enregistrez
   par exemple `METRICS_API_KEY` avec sa valeur dans le projet ou l’organisation.
   Vous pouvez vous arrêter là. Une clé enregistrée ne déclenche aucun appel.
2. Choisissez **Utiliser → API sur mesure**. Donnez à la connexion le nom
   « Stats », indiquez son origine HTTPS et choisissez l’en-tête demandé
   par votre fournisseur. Une clé brute dans `Authorization` et une clé
   précédée de `Bearer` sont deux options distinctes.
3. Choisissez **Tâches uniquement** pour laisser le dashboard lire les
   relevés sans lui permettre d’appeler le fournisseur. Pour une connexion
   d’organisation, autorisez le projet concerné.
4. Choisissez **Domaine entier** si le code sélectionne le chemin à chaque
   appel. **Limiter par endpoint** fixe les chemins autorisés, leur méthode
   et leurs paramètres. Pour l’exemple ci-dessous, utilisez la méthode
   `GET`, le chemin `/v1/stats`, les paramètres `from, to` et l’identifiant
   SDK `stats`.

Gardez les clés dans les secrets. Une variable lue par
`await milk.env.get("SITE_TITLE")` est accessible aux utilisateurs de
l’application. Le SDK ne peut pas récupérer la valeur d’un secret.

## Tout préparer dans le Studio

Dans **Studio → Tâches → Synchroniser une API**, sélectionnez la connexion.
Vous pouvez aussi y connecter une API réservée à cette application.
Avec l’endpoint fixe ci-dessus, collez cet objet dans **Paramètres (JSON)**.

```json
{"from": "{{hour_ago}}", "to": "{{now}}"}
```

Avec **Domaine entier**, renseignez aussi le chemin `/v1/stats` et collez
le même objet dans **Paramètres d’URL (JSON)**.

1. Créez la table de relevés `releves_stats` et deux colonnes de type
   nombre. Reliez `visiteurs` à `data.unique` et `vues` à `data.views`.
2. Dans **Vérifier sur une réponse fictive**, essayez
   `{"data":{"unique":123,"views":456}}`. Cet exemple reste dans le navigateur.
   Remplacez les chemins par ceux de votre fournisseur.
3. Choisissez **Toutes les heures**, le fuseau et **Vérifier l’horaire**.
   Créez le brouillon. Milk peut y ajouter la première table de l’application.
4. Dans **Tâches**, vérifiez que le sélecteur indique le bon brouillon.
   Cliquez sur **Tester la tâche**, relisez la méthode, la destination et
   les paramètres, puis lancez le test. Il contacte réellement la source
   sans ajouter de relevé. **Tester les lectures** regroupe les calculs
   et les lectures autorisées. Chaque POST demande sa propre confirmation.
5. Dans **Versions → Publier**, vérifiez le bilan. Les résultats restent
   indicatifs. Un test raté ou manquant ne bloque pas la publication.
   Les contrôles du code et les autorisations restent obligatoires.
6. Sur la version en ligne, **Exécuter maintenant** ajoute le premier
   relevé. Vérifiez le nombre de lignes et la date dans l’historique.
   Vérifiez la prochaine exécution. Milk planifie les nouveaux relevés et
   les relevés modifiés à la publication. Un POST nécessite une confirmation
   supplémentaire. Une tâche déjà suspendue le reste. Pour reprendre une
   tâche, cliquez sur **Activer**. **Suspendre** arrête le calendrier.
7. Après l’échéance, lancez `milk jobs ventes --verify --json` en remplaçant
   `ventes` par l’identifiant de l’application. Le bilan distingue les
   lignes écrites par la dernière exécution et le total visible en base.

### Retrouver la source en retard

Si **Tâches** affiche **2 sources à jour sur 3**, sélectionnez la source en
pause. Sur un grand tableau, ce raccourci déplie son horaire et ses actions.
Dans **Diagnostic et suivi**, copiez le diagnostic pour votre agent. Il
identifie la version à examiner sans transmettre le contenu des relevés.

Après correction, **Tester la tâche** vérifie le résultat sans l’enregistrer.
**Exécuter maintenant** ajoute un relevé manuel. Seul le passage automatique
attendu sur cette version confirme la reprise. Si la tâche est suspendue,
le propriétaire doit d’abord l’activer. Pour une requête POST, vérifiez les
effets chez le fournisseur avant de confirmer l’envoi.

Le propriétaire peut retirer une source facultative du suivi sans changer
son horaire. Pour vérifier aussi qu’une source indispensable existe encore,
ajoutez son nom à la commande, par exemple
`milk jobs ventes --verify --if-version 4 --expect sync_stats --json`.

### Comprendre un échec

- **`JOB_FIELDS`** indique la colonne, le chemin JSON s’il existe, le type
  attendu et le type reçu. Ouvrez **Structure reçue** pour repérer une liste
  vide ou un champ absent. Les valeurs sont masquées. Un script peut convertir
  un texte comme `"42"` pour une colonne numérique.
- **`JOB_SIZE`** indique la taille du relevé en octets, après sélection des
  champs ou calcul du script. La limite est de 65 536 octets (64 Kio) en
  JSON UTF-8. Le chemin `$` sélectionne toute la réponse. Préférez quelques
  champs ou un calcul de totaux.
- **`JOB_TOO_LARGE`** sur un GET ou **`JOB_SOURCE_SIZE`** pour un script
  demande de limiter les données à la source. Le calcul ne peut pas réduire
  une entrée déjà refusée. Filtrez les dates ou les champs côté fournisseur.
- **Résultat inconnu**. Un POST a pu atteindre le fournisseur. Vérifiez
  son journal avant de renvoyer quoi que ce soit. Un test ne peut pas
  annuler un effet externe. Utilisez une clé en lecture seule.
- **HTTP 406**. Si le service exige les deux formats, modifiez la connexion
  API sur mesure et sélectionnez **Format de réponse → JSON et flux
  d’événements (SSE)**. Milk envoie `Accept: application/json, text/event-stream`.
  Vérifiez les autorisations de l’organisation, puis créez un nouveau brouillon.

Pour une requête JSON-RPC, Milk conserve l’enveloppe et attend l’identifiant
demandé. Un résultat peut par exemple se lire via `result.structuredContent.total`.
Les appels `tools/call` vers un chemin finissant par `/mcp` négocient déjà
les deux formats automatiquement. Les modes JSON et JSON avec SSE font un
seul appel. Vérifiez les exigences du fournisseur, par exemple celles
d’[OpenSEO](https://www.openseo.so/docs/mcp).

### Connecter un serveur qui demande une session MCP

Dans **API sur mesure → Format de réponse**, choisissez **MCP avec
initialisation de session**. Indiquez le chemin du serveur, le nom exact
de l’outil et l’identifiant de l’action Milk. Chaque action autorise un
outil pour les tâches uniquement. Choisissez une clé en lecture seule.
Utilisez un nouveau brouillon si vous changez le format d’une action existante.

Dans **Tâches → Synchroniser une API**, sélectionnez cette action et
complétez `params.arguments` dans le JSON proposé. Milk gère la
[session MCP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
sur le serveur. Après l’appel, Milk ferme son client et oublie l’identifiant.
En cas d’expiration ou de coupure, la tâche s’arrête sans renvoyer l’appel.
La prochaine exécution ouvrira sa propre session.

L’application doit lire la nouvelle table pour afficher ces chiffres.
Évitez de remplacer les données réelles par des chiffres d’exemple quand
la première lecture n’a pas encore réussi.

## Préparer le même brouillon avec la CLI

Avec la [CLI](cli.md) 1.6 ou ultérieure, commencez par vérifier l’organisation
du jeton et les sources accordées au projet. Changer d’organisation dans le
navigateur ne déplace pas le jeton.

```sh
milk whoami --json
milk apps --json
milk jobs mon-dashboard --json
```

Ajoutez à votre `milk.yaml` le contenu utile sous `services`, en conservant
les autres entrées. Cet exemple utilise l’endpoint fixe.

```yaml
app: mon-dashboard
frontend: web
services:
  database: {schema: milk/schema.yaml}
  api: [stats]
  jobs:
    sync_stats:
      cron: "0 * * * *"
      timezone: Europe/Paris
      action:
        type: api_snapshot
        api: stats
        method: GET
        input: {from: "{{hour_ago}}", to: "{{now}}"}
        table: releves_stats
        fields: {visiteurs: data.unique, vues: data.views}
```

Dans `milk/schema.yaml`, ajoutez une table `report` qui conserve l’historique.

```yaml
tables:
  releves_stats:
    visibility: report
    columns: {visiteurs: number, vues: number}
```

Pour une action avec chemin libre, remplacez `input` par cet objet.

```yaml
input:
  path: /v1/stats
  query: {from: "{{hour_ago}}", to: "{{now}}"}
```

Pour une autre source en GraphQL, déclarez une action POST dédiée dans
`services.api`, puis ajoutez une tâche avec sa propre table de relevés.
Sur un endpoint GraphQL, plusieurs opérations partagent le même chemin.
Utilisez une clé limitée à la lecture des données nécessaires. Cet exemple
suppose une action `tickets` à chemin libre et une colonne numérique `ouverts`
dans la table `releves_tickets`.

```yaml
sync_tickets:
  cron: "5 * * * *"
  timezone: Europe/Paris
  action:
    type: api_snapshot
    api: tickets
    method: POST
    input:
      path: /graphql
      body:
        query: "query { issues { totalCount } }"
    table: releves_tickets
    fields: {ouverts: data.issues.totalCount}
```

Adaptez la requête au schéma réel. Pour un endpoint fixe `POST /graphql`
qui autorise le champ `query`, passez directement `input: {query: "…"}`.
Une réponse GraphQL partielle avec `errors`, une valeur manquante ou un
type incorrect empêche l’ajout de la ligne entière. Si le résultat d’un
POST est incertain, vérifiez l’historique chez le fournisseur avant de
relancer manuellement.

### Faire glisser les périodes sans redéployer

Milk recalcule les dates dans les valeurs de `input` à chaque exécution,
y compris pour la source API d’un script. Les dates suivent le fuseau de la
tâche (UTC par défaut). `{{now}}` et `{{hour_ago}}` restent des instants UTC.

| Période | Début | Fin |
| --- | --- | --- |
| Sept jours, aujourd’hui inclus | `{{today-6}}` | `{{today}}` incluse |
| Les sept jours précédents | `{{today-13}}` | `{{today-7}}` incluse |
| Semaine précédente, du lundi au dimanche | `{{week_start-1}}` | `{{week_end-1}}` incluse |
| Six mois, mois en cours compris | `{{month_start-5}}` | `{{month_start+1}}` exclue |

Pour lire une période par mois, utilisez six tâches aux noms stables.
Dans cet exemple fictif, le fournisseur accepte une date de début incluse
et une date de fin exclue. La tâche du mois le plus ancien utilise
`query: {from: "{{month_start-5}}", until: "{{month_start-4}}"}`. Décalez les
deux bornes d’un mois pour chaque tâche suivante. Celle du mois courant
utilise `{{month_start}}` et `{{month_start+1}}`. Le 29 décembre, les six
lectures couvrent juillet à décembre. Le 1er janvier, elles couvrent août
à janvier. Enregistrez aussi la période dans chaque relevé pour la retrouver.

`{{week_start}}` désigne le lundi de la semaine en cours, `{{week_end}}` son
dimanche. Utilisez un décalage signé, sans espace ni zéro initial, de
1 à 366 jours pour `today`, de 1 à 53 semaines pour `week_start` ou `week_end`,
de 1 à 24 mois pour `month_start`. Pour la période en cours, omettez le
décalage. `{{yesterday}}` et `{{week_ago}}` équivalent à `{{today-1}}` et `{{today-7}}`.

Les dates utilisent le format `YYYY-MM-DD` par défaut. Si l’API attend des
instants, ajoutez `|start` pour obtenir la première seconde de la journée
locale ou `|end` pour inclure sa dernière seconde. Milk renvoie chaque borne
en UTC au format `YYYY-MM-DDTHH:mm:ssZ`. Par exemple, pour chercher les
éléments créés au cours des sept derniers jours, aujourd’hui compris,
vous pouvez utiliser `created:{{today-6|start}}..{{today|end}}`.

Avec `Europe/Paris`, la journée du 29 mars 2026 commence le
`2026-03-28T23:00:00Z` et se termine le `2026-03-29T21:59:59Z`. Milk calcule
chaque borne avec le décalage applicable à cet instant. Pour la semaine
précédente, utilisez `{{week_start-1|start}}` et `{{week_end-1|end}}`.
Pour tout le mois avec une borne de fin exclue, utilisez `{{month_start|start}}`
et `{{month_start+1|start}}`. `{{month_start|end}}` termine le premier jour du
mois. `{{now}}` et `{{hour_ago}}` ne prennent aucun suffixe.

Pour un alias GraphQL, ajoutez
`|id` et préfixez le résultat par une lettre. Exemple fictif pour un
paramètre `body.query` dans le YAML de la tâche.

```yaml
query: |
  query {
    w_{{week_start-1|id}}: tickets(from: "{{week_start-1}}", to: "{{week_end-1}}") {
      totalCount
    }
  }
```

Le 29 décembre 2026, l’alias devient `w_2026_12_21` et la période va du
21 au 27 décembre. Utilisez un script pour lire une clé qui change chaque
semaine. Pour un chemin `fields` fixe, donnez à l’alias un nom constant
comme `semaine_precedente`. Milk laisse les noms de propriétés JSON,
l’adresse de la connexion et les autorisations inchangés.

## Calculer un relevé avec JavaScript

Dans **Tâches → Script JavaScript**, choisissez une source, un nom et un
horaire. **Tester le calcul** utilise uniquement votre exemple fictif.
Milk suggère les colonnes d’après le résultat. Créez ensuite un brouillon
et utilisez **Tester la tâche** pour essayer la source complète. Le script
peut aussi fonctionner seul avec `today`, `now` et `timezone`.

Pour adapter une synchronisation existante, choisissez **Transformer avec
JavaScript** sur sa carte. Milk reprend la requête, la destination et
l’horaire. Il traduit les chemins JSON en code modifiable et propose un
exemple fictif. Ajustez cet exemple aux types réels du fournisseur avant
de tester le calcul. À la publication, vérifiez les horaires et les
permissions. Une tâche volontairement suspendue reste en pause.

Par exemple, pour additionner les montants réglés d’une réponse JSON fictive
`{"items":[{"amount":"25.50","paid":true},{"amount":"5.00","paid":false}]}`,
déclarez l’action GET `factures` dans `services.api`, une table de relevés
avec `total: number` et `jour: text`, puis ajoutez ceci à `services.jobs`.

```yaml
ventes:
  cron: "0 8 * * *"
  timezone: Europe/Paris
  action:
    type: script
    table: releves_ventes
    source:
      type: api
      api: factures
      method: GET
      input: {path: /factures, query: {date: "{{yesterday}}"}}
    code: |
      const reglees = data.items.filter(item => item.paid);
      const total = reglees.reduce((somme, item) => somme + Number(item.amount), 0);
      return { total, jour: today };
```

`data` contient la réponse de l’API. Adaptez les champs et la pagination
à votre fournisseur. Un script traite une réponse par exécution. Pour
calculer sur les données de l’app, remplacez la source par la sélection
ci-dessous et utilisez `rows` à la place de `data.items`.

```yaml
source: {type: rows, table: commandes, columns: [amount, paid], limit: 100}
```

Le script voit les dernières lignes de la table d’équipe ou de relevés
de la révision choisie, au maximum 500 lignes et 1 Mio d’entrée. Un
brouillon lit sa base d’aperçu. Vérifiez les cas où elle est vide.
Milk fournit les dates et les données, puis écrit le résultat d’une
exécution réelle. Le JavaScript synchrone ne reçoit ni les clés ni un
accès réseau. Le calcul dispose de 300 ms et de 16 Mio de mémoire.

### Réduire une réponse avant de l’enregistrer

Voici deux exemples de calcul à coller dans **Code JavaScript**. Les formats
d’entrée sont fictifs. Adaptez les chemins et les contrôles de pagination
à l’action autorisée. Un calcul reçoit une seule réponse. Si elle est
incomplète, faites échouer le calcul pour conserver le dernier relevé fiable.

Pour un rapport Search Console via OpenSEO, vérifiez d’abord que la requête
MCP aboutit. Le script s’exécute après la réponse et ne peut pas corriger
un HTTP 406. Essayez le calcul avec
`{"result":{"structuredContent":{"complete":true,"rows":[{"clicks":2,"impressions":25}]}}}`.
Les colonnes `clics` et `impressions` sont de type `number`.

```javascript
// OpenSEO
const rapport = data.result.structuredContent
if (rapport.complete !== true || !Array.isArray(rapport.rows)) throw Error()
let clics = 0, impressions = 0
for (const ligne of rapport.rows) {
  for (const n of [ligne.clicks, ligne.impressions]) {
    if (!Number.isSafeInteger(n) || n < 0) throw Error()
  }
  clics += ligne.clicks
  impressions += ligne.impressions
}
if (!Number.isSafeInteger(clics) || !Number.isSafeInteger(impressions)) throw Error()
return { clics, impressions }
```

Pour un rapport Pennylane, limitez la requête à la période souhaitée.
Essayez `{"items":[{"amount_before_tax":"125.40","currency":"EUR"}],"has_more":false}`.
Ce calcul additionne des montants en euros à deux décimales, avoirs compris.
Il écrit deux colonnes `number` et conserve les montants en centimes.

```javascript
// Pennylane
if (data.has_more !== false || !Array.isArray(data.items)) throw Error()
let total_ht_centimes = 0
for (const facture of data.items) {
  const montant = facture.amount_before_tax
  if (facture.currency !== "EUR" || typeof montant !== "string" ||
      !/^-?\d+\.\d{2}$/.test(montant)) throw Error()
  const centimes = Number(montant.replace(".", ""))
  total_ht_centimes += centimes
  if (!Number.isSafeInteger(centimes) || !Number.isSafeInteger(total_ht_centimes)) throw Error()
}
return { total_ht_centimes, factures: data.items.length }
```

## Afficher le dernier relevé

Pour un relevé horaire, ces deux composants suivent une seule tâche et
signalent un retard après 90 minutes. La date affichée est celle du relevé,
y compris s’il a été ajouté manuellement. Le propriétaire vérifie le bon
fonctionnement du calendrier dans **Tâches**.

```html
<milk-metric table="releves_stats" column="visiteurs" label="Visiteurs"
  operation="latest" job="sync_stats" stale-after="90"></milk-metric>
<milk-trend table="releves_stats" column="visiteurs" label="24 derniers relevés"
  points="24" job="sync_stats" stale-after="90"></milk-trend>
```

La source sélectionnée peut être vide dans un aperçu. Une app existante
conserve son propre code. Pour adapter sa lecture, préparez un brouillon,
vérifiez les états vide et en retard, puis examinez le rendu avant publication.

### Avec une vue sur mesure

Ajoutez `<p id="releve" aria-live="polite"></p>` dans l’app. Après le
chargement du SDK et de cet élément, abonnez la vue à la table. Le filtre
`job/sync_stats` cible cette tâche, même si d’autres écrivent dans la même
table. Adaptez-le au nom déclaré dans `services.jobs`. Utilisez `range(0, 0)`
pour demander une seule ligne au serveur. Avec `limit(1)` le SDK découpe
après réception et la lecture échoue au-delà de 1 000 lignes correspondantes.

```js
async function afficherReleve(sortie) {
  const { data, error } = await milk.from("releves_stats")
    .select("visiteurs, vues, created_at")
    .eq("user_id", "job/sync_stats")
    .order("created_at", { ascending: false }).range(0, 0);
  if (error) {
    sortie.textContent = "Lecture indisponible";
    return;
  }
  const dernier = data[0];
  if (!dernier) {
    sortie.textContent = "En attente du premier relevé";
    return;
  }
  const date = new Date(dernier.created_at);
  const ancien = Date.now() - date.getTime() > 90 * 60 * 1000;
  sortie.textContent = [
    dernier.visiteurs + " visiteurs", dernier.vues + " vues",
    date.toLocaleString("fr-FR"), ancien ? "À actualiser" : "À jour"
  ].join(" · ");
}

const sortie = document.getElementById("releve");
const arreter = milk.from("releves_stats").subscribe(() => afficherReleve(sortie));
```

Si l’app change de vue sans recharger la page, appelez `arreter()` quand
cette vue disparaît. La tâche planifiée continue sur le serveur.

Contrôlez la version dans le dossier du projet puis proposez le brouillon.

```sh
milk check --connected --json
milk deploy --dry-run --json
milk deploy --draft --json
```

Avec la CLI, `milk jobs --json` dans le dossier du brouillon ou
`milk jobs <url-de-l-aperçu> --json` affiche les résultats dans `tests`.
Le champ `recentRuns` concerne toujours la version en ligne. L’ouverture
de l’aperçu ne lance aucune tâche. Le propriétaire choisit les tests,
vérifie les horaires et les pauses conservées avant de publier. Sur la version
publiée, vérifiez `enabled`, `nextRun` et le dernier passage automatique.

## Conserver le dashboard en privé

Par défaut, Milk demande la connexion et vérifie les accès des membres.
Les tables `report` restent internes. Si vous rendez le site public depuis
**Studio → Accès**, seuls le site livré et les colonnes d’équipe explicitement
sélectionnées sont visibles sans compte. Vérifiez aussi le contenu des fichiers
embarqués. Utilisez **Voir comme un visiteur** pour contrôler ce parcours.

Pour partager le site sans compte Milk, ouvrez **Accès → Partager avec un
mot de passe**. Choisissez les colonnes d’équipe visibles et envoyez le mot
de passe séparément. Chaque visite dure 12 heures au maximum. Vous pouvez
couper les accès en changeant le mot de passe dans **Gérer le lien** ou en
choisissant **Désactiver le lien protégé**. Les données déjà consultées restent connues
des visiteurs. Les tables `report` restent réservées aux membres autorisés
même avec ce mode de partage.
