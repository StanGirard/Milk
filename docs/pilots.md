# Neuf applications Milk en français

Chaque dossier contient un projet autonome. Depuis le dossier choisi, lancez
`milk dev` pour l’essayer avec le SDK local. Le manifeste pointe sur `web/`,
qui contient les fichiers prêts à servir. Il n’y a ni compilation du frontend
ni dépendance distante. Le SDK est fourni par Milk à l’adresse `/sdk.js`.
Les tables de production sont vides à la création. Congés, Déjeuner du jeudi, Stock de
l’atelier et Comptoir tournent aussi sur la page d’accueil, avec des lignes fictives
gardées en mémoire par la page.

Une application créée depuis un modèle est une copie indépendante. Elle ne suit
pas les versions suivantes du modèle. Pour y reporter une colonne ajoutée ici,
remplissez-la d’abord dans les lignes existantes, sinon l’écran les ignore.

## Essai à deux sur quatre semaines

Proposez à cinq équipes volontaires de tester trois tableaux de bord et
deux registres de stock. Chaque binôme réunit un créateur et un collègue
qui découvre l’app. Utilisez deux comptes, deux brouillons et des données
fictives dans une app privée pour la première séance.

1. Observez pendant quinze minutes. Le créateur choisit le bon brouillon,
   le publie et partage l’app. Relevez la première hésitation. En cas de
   blocage, donnez seulement le bon accès et le bon lien, puis réessayez.
2. Sur un tableau, le collègue explique quel chiffre utiliser aujourd’hui
   si l’autre date d’hier. Sur Stock, partez de sept pièces pour un minimum
   de dix. Après une sortie et un rechargement, chacun doit voir six pièces,
   quatre à commander et une seule sortie.
3. En fin de deuxième semaine, changez les données et visez quatre réussites
   sans aide sur cinq. Vérifiez le refus d’accès avec un compte extérieur.
   Suspendez l’élargissement en cas de publication ou d’exposition involontaire.
4. En semaines trois et quatre, vérifiez après coup si le même collègue
   a refait le travail chaque semaine, sans rappel ni double saisie. Visez
   trois équipes sur cinq, abandons compris. Un aperçu ou une ouverture
   seule ne compte pas. Demandez un exemple et une trace autorisée, sans
   consigner son contenu. Ces seuils servent à décider de la suite de l’essai.

## Dossiers

Lancez `milk create dossiers mon-atelier --draft --json` ou ouvrez le [modèle](../examples/dossiers/) depuis le portail. Le brouillon contient six dossiers fictifs. Essayez le filtre par client, la modification du budget et le rattachement d’un document personnel. Ajoutez une colonne dans `milk/schema.ts` pour obtenir un nouveau champ sans modifier le HTML. Voir [le parcours de bout en bout](front.md).

## Congés

Dans `examples/conges`, cliquez sur un jour ouvré pour poser une absence ou la
retirer. Un glissement en pose plusieurs. Chaque jour est une ligne de la table
collective `absences`, avec le nom affiché de la personne. Le bas de la page
compte ses jours du mois affiché. La colonne `month` limite chaque lecture au
mois affiché et à ses voisins, car une requête s’arrête à 1 000 lignes.

Les jours fériés sont calculés dans `web/holidays.js` pour la France
métropolitaine. L’Alsace-Moselle et l’outre-mer ont d’autres dates. Adaptez ce
fichier avant de vous en servir ailleurs. L’application montre qui est absent.
Elle ne gère ni solde ni validation.

## Déjeuner du jeudi

Dans `examples/dejeuner`, chaque membre a une voix par semaine. Voter pour une
autre adresse la déplace, voter à nouveau pour la même la retire. La ligne de
`votes` porte la date du jeudi, les compteurs repartent donc de zéro la semaine
suivante. Les adresses de `places` restent. Si deux appareils ajoutent chacun un
premier vote, le dernier compte.

## Stock de l’atelier

Dans `examples/stock`, ajoutez une pièce avec **7** en quantité de départ et
**10** en minimum. Demandez à un collègue d’appuyer une fois sur **−**. Après
rechargement, il reste **6** pièces et **4 à commander**. Dépliez le dernier
geste pour vérifier qu’il n’y a qu’une sortie. Le bandeau compte les références
à compléter et les cases vides montrent les pièces manquantes.

Le stock initial est enregistré dans `items.quantity` sans mouvement.
Ensuite, **−** et **+** utilisent [`increment` avec `append`](sdk.md) pour
modifier la quantité et ajouter une ligne datée dans `movements` en une
seule transaction. Deux personnes peuvent se servir en même temps. Si une
seule pièce reste, une seule sortie est acceptée. Une erreur d’écriture
dans l’historique annule le décompte. Si la réponse se perd, choisissez
**Actualiser** et vérifiez le stock avant toute nouvelle saisie.

L’application lit les références par pages de 1 000 et affiche les vingt
derniers mouvements du jour. Les autres restent en base. Une copie existante
conserve ses données et son code. Pour l’adapter sur une version de Milk
compatible avec `append`, testez les fichiers de `web/` dans un brouillon.
Le schéma ne change pas.

Après `npm run build`, lancez le test de concurrence et le parcours Chromium
à deux comptes fictifs sur une base locale éphémère. Le premier provoque
aussi un refus d’insertion dans PostgreSQL pour vérifier l’annulation du
décompte. Les [prérequis de test](verification.md) s’appliquent.

```sh
node --import tsx --test tests/tenant-runtime/stock.test.ts
node --import tsx --test tests/e2e/stock.browser.ts
```

## Trésorerie

Dans **Mes applications**, choisir **Trésorerie**. Le modèle démarre avec un
brouillon, même en ligne de commande avec `milk create tresorerie treso`.
Les montants de l’aperçu sont fictifs. L’activation de la version publiée
demande une lecture Stripe autorisée. La base réelle commence vide.

Exécuter la tâche **matin** puis activer l’horaire de 8 h, heure de Paris.
Le graphique utilise la dernière observation de chaque jour et laisse les
jours absents vides. Si le relevé attendu manque, le dernier montant conserve
sa date. Le bouton **Préparer le bilan** permet de copier le texte. Si une
action Slack a été choisie à la création, il permet aussi de vérifier les
chiffres et de confirmer chaque envoi. En cas de résultat incertain, vérifier
le canal avant de recommencer. Voir [le guide du modèle](../examples/tresorerie/DESIGN.md).

## Comptoir

Le [parcours guidé](quickstart.md#essayer-un-tableau-de-bord-sans-terminal)
montre comment essayer le tableau de bord, simuler un e-mail et publier
l’application. Le modèle garde les données d’exemple en mémoire. Les ventes
de l’équipe restent séparées dans `ventes`. Les montants sont en centimes.

Comparez le chiffre d’affaires, le nombre de ventes ou le panier moyen sur
7, 14 ou 30 jours avec la période précédente. Sélectionnez une date ou un
canal pour ouvrir le journal filtré. Modifiez une ligne avec un collègue.
Si sa correction a été enregistrée entre-temps, rechargez la ligne avant de
reprendre votre saisie.

Le bilan reprend les totaux de la période choisie au moment de sa préparation.
L’action d’envoi utilise [Resend](services.md#resend). La tâche `releve`
prend chaque matin une photographie de l’ensemble des ventes, toutes dates
confondues, après activation par le propriétaire dans **Studio → Tâches**.
Retrouvez ces cumuls dans **Relevés**.

## Point du matin

Dans `examples/point-du-matin`, le journal et le tableau présentent les mêmes
appels d’offres. Le filtre court inclut aujourd’hui, demain et après-demain
selon le calendrier local. Le connecteur Crispy utilise l’identité du lecteur
et autorise uniquement `crispy_find_tenders`. En cas d’indisponibilité, utilisez
**Exemples fictifs** pour explorer les deux vues sans lancer de nouvelle requête
Crispy. **Retour à Crispy** rétablit la source connectée.

Le carnet `notes` est personnel. Chaque note est associée à un marché par
`externalId`, puis à défaut par `opportunityId` ou par le triplet titre,
acheteur et date limite. Dans ce dernier cas une modification de ces
informations change la clé. Les exemples ont leurs propres clés. Leurs notes
sont elles aussi enregistrées dans Milk.

## Pistes

Dans `examples/pistes`, ouvrez une affiche du festival fictif Onde pour
l’agrandir. **Comparer les pistes** juxtapose deux versions. Choisir la même
affiche des deux côtés les intervertit. Échap ferme la comparaison.

**Voter** publie le nom et le choix dans la table collective `votes`.
Un deuxième choix met à jour la ligne du membre courant. Le décompte retient
la dernière ligne par `user_id` en cas de premiers votes simultanés.
**Actualiser** relit les votes de l’équipe.

## Signal

Dans `examples/signal`, les 48 relevés horaires de mai 2026 sont synthétiques
et fournis dans `web/measurements.js`. Les plages de 12, 24 et 48 heures se
terminent au dernier relevé. Choisissez une heure sur le graphique, avec les
flèches ou dans le tableau. La hauteur est exprimée en mètres, la période en
secondes et la provenance en degrés depuis le nord.

Les brouillons restent en mémoire par heure jusqu’au rechargement de la page.
**Ajouter au journal** écrit une observation dans la table collective
`observations`, avec l’heure UTC du relevé dans `measured_at`.

## Vérification locale

Depuis la racine, avec Node 22.22+ et Playwright Test disponible dans
l’environnement de développement avec Chromium installé, exécutez les tests
suivants.

```sh
node --test examples/point-du-matin/deadlines.test.mjs
npx --no-install playwright test examples/*/browser.spec.mjs --workers=1
```

Les scénarios Chromium utilisent une **fixture SDK** locale, hors de `web/`.
Elle intercepte les requêtes et conserve des lignes synthétiques le temps du
test, y compris lors d’un rechargement. Les scénarios couvrent les vues
tactiles à 390 px et de bureau à 1280 px, et 280 px pour les trois modèles affichés dans les cadres étroits de la
page d’accueil. Comptoir est aussi testé à 320 px. L’authentification, les droits des
tables, le stockage durable et l’accès réel au connecteur restent à vérifier
sur une instance Milk.

Les tests vérifient la largeur de chaque vue sans enregistrer d’image par
défaut. Pour conserver les captures PNG, indiquez un répertoire privé
neuf dans `PILOT_SCREENSHOTS` pour cette exécution. Les tests refusent
d’écraser un fichier existant.

```sh
captures=$(mktemp -d) || exit 1
echo "$captures"
PILOT_SCREENSHOTS="$captures" npx --no-install playwright test examples/*/browser.spec.mjs --workers=1
```
