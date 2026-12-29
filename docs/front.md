# Créer une application avec son agent

Commencez par un geste que l’utilisateur doit pouvoir faire. Pour un atelier, ce peut être retrouver un client, ouvrir sa fiche et lui rattacher un devis. Le modèle [Dossiers](../examples/dossiers/) propose ce parcours complet, avec un thème papier et un thème sombre. Tout le code de l’interface est dans `web/`.

## Essayer Dossiers

Dans **Mes applications**, choisissez **Dossiers**, une adresse et **Créer le brouillon**. Le brouillon contient six dossiers fictifs. Essayez la recherche, ouvrez une fiche et importez un fichier texte. Enregistrez puis rouvrez le dossier. Les lignes et les fichiers de test restent dans ce brouillon. Une première publication démarre vide.

Le bouton **Copier pour mon agent** dans le lecteur ou **Studio → Versions** prépare l’adresse, la révision ouverte et la version de base. Collez le texte dans votre agent déjà [connecté à Milk](mcp.md) et ajoutez votre demande.

> Ajoute un champ « Validé » et une date de livraison aux dossiers. Garde le style actuel. Je veux vérifier la fiche sur téléphone avant de publier.

Avec la [CLI](cli.md), vous pouvez aussi commencer depuis un terminal connecté.

```sh
milk create dossiers mon-atelier --draft --json
```

Reprenez la commande `checkout` du résultat pour ouvrir cette révision précise. Les propriétaires et éditeurs voient les sources. Un changement de version entre la lecture et la mise à jour impose une nouvelle vérification.

## Un modèle de données, plusieurs écrans

Le manifeste `milk.yaml` déclare la source du schéma et le périmètre des pièces jointes.

```yaml
app: mon-atelier
frontend: web
services:
  database:
    schema: milk/schema.ts
  storage:
    visibility: personal
```

Pour une nouvelle app, `milk/schema.ts` peut tenir en quelques lignes. Sur le modèle Dossiers, conservez toutes les colonnes existantes et ajoutez seulement `valide` et `livraison`.

```ts
export default {
  tables: {
    dossiers: {
      visibility: "personal",
      columns: {
        titre: "text", client: "text", statut: "text", budget: "number",
        notes: "text", piece: "json", valide: "boolean", livraison: "text"
      }
    }
  }
} as const
```

Milk lit cet objet sans exécuter le module. Vous pouvez utiliser `.js` en retirant `as const`. Les schémas YAML et JSON restent pris en charge. Gardez une seule source hors du dossier publié. Les quatre types sont `text`, `number`, `boolean` et `json`. Pour une date civile, utilisez du texte au format `AAAA-MM-JJ` et adaptez le contrôle dans la copie du formulaire.

- Avec MCP, examinez `migration` dans `check_app` en donnant `basedOn` et les modifications exactes. Avec la CLI, lancez `milk check --connected --json`. Le contrôle local seul affiche `unchecked`.
- `create` et `add` indiquent les ajouts. `restore` signale les champs d’une ancienne version qui retrouveront leurs données. `conflicts` indique un nom incompatible, un retrait ou un changement de type ou de visibilité. `disable` signifie que le manifeste a retiré le service de base de données.
- Enregistrez le brouillon, puis testez la fiche avec des données fictives. Lors de la publication, Milk vérifie à nouveau la compatibilité dans la transaction PostgreSQL. Les nouvelles colonnes sont nulles sur les anciennes lignes. Un retour à une version précédente masque les ajouts en conservant les valeurs.

Le navigateur lit la définition autorisée de la révision ouverte avec `await milk.from("dossiers").describe()`, même sur une table vide. La page n’accorde aucun droit supplémentaire. Seule une nouvelle révision peut changer la base.

## Partir d’une page vide

En HTML, chargez `/sdk.js` une seule fois dans le `head`. Une liste avec recherche, tri, pagination et vue détaillée tient dans un élément.

```html
<milk-table table="dossiers" columns="titre,client,statut" labels="Dossier|Client|Statut"
  detail="auto" page-size="8" live></milk-table>
```

Pour une fiche sur mesure, remplacez `detail` par `row-action="Ouvrir"`. Le bloc émet `milk-row` avec l’identifiant et les valeurs des colonnes affichées. Dans Dossiers, [app.js](../examples/dossiers/web/app.js) ouvre une page à partir de cet identifiant et transmet les colonnes à [record-form](../examples/registry/src/record-form.js). Le champ `piece` utilise un sélecteur spécialisé. Les autres nouvelles colonnes reçoivent automatiquement un champ. Une mise à jour envoie les seules valeurs modifiées avec un filtre sur l’identifiant.

```sh
milk blocks table record-form documents --json
milk add table record-form documents --dry-run
milk add table record-form documents
```

Avec MCP, appelez `list_blocks` puis passez `blocks` et `registryRevision` à `check_app` et à l’outil d’écriture. Le SDK fournit les éléments connectés. Les autres blocs sont des copies JS et CSS modifiables du [registre Milk](registry.md). La commande conserve les personnalisations. Ajustez `--milk-accent`, `--milk-surface`, `--milk-radius` et les parties exposées comme `::part(title)`, `::part(value)` et `::part(column-statut)` pour adapter le rendu à votre application.

## Pièces jointes et S3

```html
<milk-documents visibility="personal" upload selectable></milk-documents>
```

L’événement `milk-upload` suit un import réussi. `milk-file` suit le choix d’un fichier. Dossiers conserve son identifiant, son nom et son type dans la ligne personnelle. Détacher une pièce laisse le document dans l’espace de son propriétaire. Les aperçus concernent les images, le texte et le JSON. La limite est de 5 Mio par fichier.

En production, le propriétaire active le stockage Milk ou choisit un bucket S3 dans **Studio → Services**. Les buckets partagés se gèrent dans **Connexions → Stockage**. `get_app` et `milk status --json` fournissent `storageSetup` si le service déclaré attend son activation. Les clés restent sur le serveur. Voir le [guide des services](services.md).

## Choisir le front

- HTML, CSS et modules JS conviennent aux applications sans compilation. Utilisez `milk init mon-app --design`.
- `milk init mon-app --vite` génère un projet TypeScript, un exemple de carnet et le plugin `@milk/vite`. Après `npm install`, `npm run build` vérifie les sources, génère le client, compile et examine les fichiers servis. `npm run dev` reconstruit le site et ouvre l’environnement local Milk avec Docker. Relancez la commande après une modification.
- Pour une app React 19, gardez son plugin JSX et ajoutez `milk()` à Vite. Les exports typés de `@milk/vite/react` se composent avec le [registre shadcn/ui](https://ui.shadcn.com/docs/cli). Le [guide CLI](cli.md#vite-and-react) détaille les versions et la configuration.

```tsx
import { MilkMetric, MilkTable } from "@milk/vite/react"

export function Repertoire() {
  return <main>
    <MilkMetric table="dossiers" label="Budget" column="budget" operation="sum" format="eur" live />
    <MilkTable table="dossiers" columns="titre,client" detail="auto" pageSize={8} live />
  </main>
}
```

Pour un contrôle complet, vérifiez une action métier, un compte sans accès, l’état vide et le téléphone dans le brouillon. L’analyse statique détecte les erreurs de branchement et de structure. Elle ne confirme ni la qualité des données d’un fournisseur ni la réussite de chaque interaction.
