# Folio

Le répertoire personnel d’un atelier de création. Le geste principal consiste à ouvrir un dossier ou à en ajouter un. Les budgets sont en euros, pas en centimes. Aucune valeur financière fictive ne doit apparaître en production.

## Forme

Le papier ivoire, l'encre verte et l'orange des chemises distinguent la feuille de travail du fond. Les grandes lettres de Georgia donnent une allure de papeterie, les contrôles restent sans empattement. Utiliser les variables du thème pour les deux modes. Sur téléphone, garder le bouton de création avant le répertoire et les champs dans une seule colonne. Le nom du dossier doit pouvoir revenir à la ligne.

## Reprise par un agent

Ajouter les nouvelles colonnes dans `milk/schema.ts`. La fiche lit la définition de la révision ouverte et ajoute les champs. Personnaliser les libellés, les choix et les champs multilignes dans `web/app.js`. Les écritures portent sur les champs modifiés de la ligne choisie. `piece` conserve uniquement l’identifiant, le nom et le type du fichier. Détacher une pièce la laisse dans l’espace personnel.

Les fichiers de `web/milk-ui` sont des copies modifiables de `@milk/record-form`. Le brouillon dispose de ses propres exemples et fichiers. En production, activer le stockage personnel dans les services de l’app. Vérifier le brouillon et le plan de migration avant de promouvoir la révision.
