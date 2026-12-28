# Modifier une application dans Milk

Les éditeurs et le propriétaire peuvent modifier une application depuis leur navigateur. Chaque enregistrement crée un brouillon distinct. Seul le propriétaire peut le publier.

## Changer un titre et une couleur

1. Dans **Comptoir**, choisissez **Modifier** dans la barre du lecteur. Depuis **Studio → Versions**, choisissez la révision de travail puis **Modifier l’application**. Le bandeau rappelle la version en ligne ou les huit premiers caractères du brouillon choisi.
2. Dans **Visuel**, touchez « Activité des ventes » dans la maquette ou choisissez le titre dans la liste **Élément de la maquette**. Saisissez « Ventes de la semaine » dans **Texte**.
3. Ajustez la couleur, le gras, l’alignement, la taille et l’espace après le titre. La mise en forme porte sur sa balise. Une icône ou un mot en italique imbriqué conserve son propre balisage.
4. Dans **Palette**, changez **Accent**. Les déclarations CSS qui partagent cette couleur évoluent ensemble. Les codes hexadécimaux unis de trois ou six chiffres sont reconnus dans les feuilles de style locales et les blocs `<style>`. Les images et les dégradés gardent leurs propres couleurs.
5. Sur ordinateur, choisissez **Format téléphone** pour contrôler les retours à la ligne. Sur téléphone, la maquette reste visible au-dessus des outils.
6. Choisissez **Enregistrer un brouillon**, puis **Essayer le brouillon**. L’application fonctionne dans un nouvel onglet avec ses données de test isolées. Vérifiez le titre et enregistrez une vente fictive pour tester le parcours réel.
7. Revenez dans l’éditeur. **Continuer à modifier** repart du brouillon enregistré. **Examiner le brouillon** sélectionne cette révision dans **Versions**, où vous pouvez consulter les contrôles avant publication.

La maquette affiche le HTML statique avec les styles et images locales pris en charge. Elle ne charge aucune ressource distante et n’exécute aucun script de l’application. Les graphiques, les contenus issus de la base et les textes écrits par JavaScript peuvent manquer ou rester à leur état initial. Vérifiez-les dans le brouillon. La maquette montre aussi les cartes de **Studio → Échanges** avec une valeur fictive ou des champs désactivés. Pour les configurer, ouvrez **Échanges**. Pour essayer les envois simulés, ouvrez le brouillon. Pour une page trop complexe à représenter, utilisez **Fichiers**.

## Ajouter une courbe à un tableau de bord

1. Dans **Studio → Données**, préparez une table avec une colonne numérique. Pour suivre un chiffre provenant d’une autre application, utilisez plutôt **Échanges → Planifier un relevé**. Conservez ce dernier brouillon comme révision de travail.
2. Ouvrez **Modifier l’application → Visuel → Courbes**. Sélectionnez la table et la colonne. Pour un relevé créé par Échanges, choisissez `valeur`.
3. Choisissez un titre, un format, le nombre de lignes récentes à lire, l’emplacement et la couleur. **Centimes en euros** affiche 7,20 € pour une valeur de 720. La valeur stockée ne change pas.
4. Cliquez sur **Ajouter la courbe**. La maquette utilise des exemples fictifs. Touchez la courbe dans la maquette ou sélectionnez-la dans la liste pour **Appliquer les réglages** ou **Retirer la courbe**. Enlever une courbe laisse les données et sa tâche intactes.
5. Enregistrez puis essayez le brouillon. Une première ligne donne une valeur datée. La courbe apparaît après deux valeurs numériques. Dépliez **Voir les mesures** pour lire le détail. Les relevés réels commenceront après publication et exécution de la tâche.

Le graphique présente les valeurs dans l’ordre de création, à intervalles visuels réguliers. Il lit uniquement la date et la colonne choisie, avec les droits de la personne qui ouvre la page. Pour un projet compilé ou une balise personnalisée dans les fichiers, utilisez le [composant HTML du SDK](sdk.md#show-a-trend).

## Modifier les sources et les réglages

Dans **Élément**, choisissez **Voir dans le fichier HTML** pour sélectionner le passage correspondant, même si d’autres textes identiques figurent dans la page. Vous pouvez aussi ouvrir **Fichiers** et filtrer les chemins. Sur téléphone, utilisez la liste **Fichier ouvert**.

- **Interface** regroupe les fichiers du dossier `frontend`. Les fichiers texte UTF-8 fournis à l’identique à l’application sont modifiables quand son `index.html` correspond à la source. Pour un texte généré au démarrage, cherchez-le dans le JavaScript.
- **Serveur et réglages** donne accès aux fichiers présents dans la révision, dont `milk.yaml`, le schéma, les données initiales, les exemples de test et le document de design déclarés. Conservez l’adresse du projet et le dossier `frontend`. Déposez les secrets dans **Studio → Variables**.
- **Autres sources** permet de consulter les fichiers en lecture seule. Les fichiers binaires restent intacts. Pour créer, déplacer ou supprimer des fichiers, ou pour reconstruire une interface compilée, récupérez les sources de la révision depuis **Studio → Code** et suivez le [guide de développement](development.md).

Les flèches du bandeau permettent d’annuler et de rétablir les modifications, y compris d’un fichier à l’autre. **Rétablir le fichier** remet le fichier ouvert dans son état initial. Les raccourcis utilisent `Ctrl` sous Linux et Windows, `⌘` sur macOS.

| Action | Raccourci |
| --- | --- |
| Chercher dans le fichier ouvert | `Ctrl + F` |
| Annuler la dernière modification | `Ctrl + Z` |
| Rétablir la modification | `Ctrl + Maj + Z` |
| Enregistrer un brouillon | `Ctrl + S` |

## Garder son travail

Les changements restent en mémoire dans l’onglet jusqu’à l’enregistrement. Enregistrez avant d’actualiser, de fermer l’onglet ou de changer d’appareil. Quitter avec des modifications locales demande une confirmation.

Milk envoie les seuls fichiers modifiés et vérifie leur révision de départ. Si le serveur refuse un fichier ou un réglage, corrigez-le dans l’éditeur puis réessayez. Si une publication survient pendant l’édition, copiez les fichiers modifiés avant d’ouvrir la nouvelle version. Le bouton **Copier le fichier** conserve le contenu complet, même si seul un passage est sélectionné.

Un brouillon peut comporter des erreurs à corriger avant publication. Consultez le fichier et la ligne indiqués, puis reprenez ce brouillon. Retrouvez le cycle de publication et les droits dans le [guide du Studio](studio.md).
