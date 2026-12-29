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
4. Relisez le brouillon et publiez-le. Ouvrez **Tâches → Exécuter maintenant**
   pour vérifier une première lecture réelle. Vérifiez le nombre de lignes
   et la date dans l’historique.
5. Cliquez sur **Activer** pour les passages suivants. La prochaine exécution
   doit apparaître. **Suspendre** arrête le calendrier.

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

## Afficher le dernier relevé

Ajoutez `<p id="releve" aria-live="polite"></p>` dans l’app. Après le
chargement du SDK et de cet élément, abonnez la vue à la table. Le premier
affichage et chaque nouveau relevé utilisent la ligne la plus récente.

```js
async function afficherReleve(sortie) {
  const { data, error } = await milk.from("releves_stats")
    .select("visiteurs, vues, created_at")
    .order("created_at", { ascending: false }).limit(1);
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

Le propriétaire publie et active chaque tâche dans le Studio.
`milk jobs --json` permet ensuite de vérifier `enabled`, `nextRun` et
`recentRuns`. Les aperçus ne déclenchent aucun passage réel.

## Conserver le dashboard en privé

Par défaut, Milk demande la connexion et vérifie les accès des membres.
Les tables `report` restent internes. Si vous rendez le site public depuis
**Studio → Accès**, seuls le site livré et les colonnes d’équipe explicitement
sélectionnées sont visibles sans compte. Vérifiez aussi le contenu des fichiers
embarqués. Utilisez **Voir comme un visiteur** pour contrôler ce parcours.
