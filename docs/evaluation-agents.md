# Milk pour les applications internes créées par des agents

## Conclusion

Le test utile pour une équipe est la relève. Après le premier aperçu, une autre personne doit pouvoir ouvrir le bon brouillon, comprendre les effets de sa publication, accorder un accès précis et reprendre le projet si le service tombe en panne. Un outil qui réussit uniquement sa première démonstration coûte rapidement du temps à son propriétaire.

Cinq revues spécialisées ont porté sur le code, les interfaces et les parcours de Milk. Une sixième revue a confronté ces propositions. Les parcours reposent sur des données synthétiques, des captures et des essais techniques. Ils ne mesurent ni l’adoption, ni la satisfaction d’une équipe réelle.

## Le cas qui départage les options

Une responsable veut suivre la trésorerie. Elle a besoin du solde disponible dans une devise donnée, de son évolution et du dernier relevé réussi. À 8 h, même navigateur fermé, le relevé doit alimenter une table d’équipe. En cas de panne, l’ancien solde doit rester visible avec sa date. Un membre peut ensuite préparer un message Slack, en vérifier le contenu et l’envoyer à l’équipe.

Cette demande fait intervenir une seule application, deux fournisseurs et trois décisions humaines. Qui choisit le compte et le canal ? Qu’est-ce que les utilisateurs du projet peuvent faire ? Qui décide de publier et d’activer l’horaire ?

## Cinq lectures du parcours

| Spécialité | Constat | Décision produit |
| --- | --- | --- |
| Produit | Un tableau de bord prend de la valeur au deuxième jour, quand les données ont changé et que le responsable peut agir. | Conserver l’historique, rendre la fraîcheur visible et proposer une action volontaire. Vérifier le résultat en revenant le lendemain. |
| Expérience utilisateur | Une personne peut reprendre le mauvais brouillon et confondre une configuration immédiate avec la prochaine publication. | Épingler la révision dans le lien, le sélecteur, les données, le code et les tâches. Signaler les effets immédiats et les autres propositions qui deviendront obsolètes. |
| Interface | À 360 px de large, les neuf boutons du Studio repoussaient le contenu à environ 428 px. Une demande pouvait être séparée du service concerné par plusieurs écrans. | Garder la navigation latérale sur ordinateur. Sur téléphone, réunir choix de section et révision sur une ligne. Mettre les demandes avant les réglages. |
| Développement | Un script chargé avant le SDK, un import absent derrière une importmap ou un message Slack mal formé pouvaient passer des contrôles. Les projets imbriqués et les abonnements abandonnés compliquaient la reprise. | Contrôler les fichiers effectivement servis et les paramètres connus. Générer les types, garantir une source éditable, annuler les lectures devenues inutiles. |
| Architecture | Une ancienne copie pouvait viser une app recréée à la même adresse. Un changement de droit sur un projet pouvait perturber un autre projet. Une erreur de brouillon pouvait rester visible en ligne. | Vérifier l’identité de la révision sous verrou. Suivre la permission du projet et le contrat de l’action. Séparer les incidents de chaque activation. |

## Ce que la contre-expertise a changé

**Priorité à la reprise de bout en bout.** Un moteur général de workflows ou une refonte complète des rôles n’aident pas à décider si le prochain bouton « Publier » est approprié. Le Studio et les agents utilisent maintenant un même bilan serveur pour la révision visée. L’ouverture du navigateur, le chargement du SDK et un appel réussi y sont des observations. La personne qui valide doit encore tester le parcours métier.

**Un secret a une portée et une destination.** Une organisation peut créer `CRM_API_KEY` avant d’installer son API. Un projet peut créer un secret homonyme indépendant. Le responsable rattache la référence à une connexion. Le projet consommateur demande les actions utiles. Cette distinction permet de faire tourner une clé partagée sans distribuer sa valeur. L’agent voit les opérations et les paramètres. Une variable lue par `milk.env.get` est publique pour les utilisateurs de l’application.

**Les changements significatifs doivent être visibles.** Modifier le titre d’une action conserve son autorisation. Modifier sa destination, sa méthode ou ses entrées impose une nouvelle vérification. La rotation contrôle les opérations Stripe retenues, le mode de la clé et, pour Slack, l’espace du bot. Le mode Stripe ne prouve pas l’identité du compte marchand. Modifier les filtres ou les valeurs d’une tâche peut la mettre en pause lors de la publication, même si son nom et son horaire sont identiques.

**Une autorisation survit à la publication.** L’administrateur examine une demande rattachée à une révision. Le droit est accordé au projet pour cette action. Les versions suivantes doivent toujours la déclarer. Les modifications de droits sont immédiates. Restaurer du code ancien ne rétablit aucun accès révoqué.

**Une erreur réseau peut cacher un envoi réussi.** Si un fournisseur a pu accepter un envoi avant une coupure, Milk signale le résultat incertain. L’utilisateur vérifie le canal ou le journal du fournisseur avant toute nouvelle tentative. Un robot qui renvoie automatiquement un message dans ce cas risque de le publier deux fois.

## Parcours à essayer

Pour essayer directement le cas des experts, choisir **Trésorerie** ou exécuter `milk create tresorerie treso --json`. Le modèle demande une lecture de solde Stripe. Le partage Slack est facultatif. En production, la base reste vide jusqu’au premier relevé. Le brouillon ne déclenche aucun appel financier.

1. Dans Applications, choisir **Décrire mon application**. Sélectionner une action réellement disponible et copier la consigne. Si aucune connexion n’existe, l’administrateur peut en configurer une dans **Connexions**, ou le propriétaire dans **Studio → Variables**.
2. Préparer un brouillon avec `create_app` ou `milk deploy --draft --json`. Utiliser son identifiant pour `get_app`, `read_files` et `read_data`. Tester une écriture dans la base d’aperçu puis vérifier qu’elle reste isolée.
3. Vérifier le bilan. Une action Slack attend `text`. Une réponse fictive ne rend pas une entrée invalide acceptable. Si l’accès manque, utiliser le lien d’examen. Vérifier le projet, le canal ou l’opération et les membres concernés avant de cocher la permission.
4. Revenir au même brouillon. Relire le nombre de personnes concernées, les autres brouillons et les tâches à activer. Publier puis activer l’horaire voulu. Un utilisateur peut effectuer les actions offertes par le projet. Un éditeur peut également récupérer les sources et proposer des versions.
5. Pour reprendre après un incident, utiliser la consigne de correction, ouvrir la révision concernée et proposer un nouveau brouillon. Comparer les résultats avant de changer la version en ligne.

## Vérification reproductible

Avec Node 22.22+ ou 24, PostgreSQL natif et les dépendances décrites dans le guide de contribution, exécuter depuis la racine du dépôt.

```sh
npm ci
npm run check
npm run build
node --import tsx --test tests/e2e/{integrations,services,treasury}.browser.ts
node --test examples/tresorerie/balance.test.mjs
npx --no-install playwright test examples/tresorerie/browser.spec.mjs
node --import tsx --test tests/tenant-runtime/{integrations,problems,jobs,snapshots,services}.test.ts
node --import tsx --test packages/sdk/test/{generate,transport}.test.ts
```

- **Création, autorisation et publication**. Le navigateur installe Stripe au niveau de l’organisation, Slack au niveau du projet, et deux valeurs de titre distinctes. Il constate le blocage, ouvre le dialogue ciblé sans permission précochée, approuve, revient à la révision et publie. Les réponses et envois des fournisseurs sont synthétiques.
- **Concurrence et corrections**. Les tests de révision couvrent deux propositions concurrentes, la recréation à la même adresse, l’abandon d’un brouillon et la révocation. Les tests de problèmes séparent aperçu, publication et restauration. Le nettoyage conserve la base en ligne, les révisions et les brouillons actifs.
- **Tableaux de bord**. Le test du transport annule cent abonnements en attente de connexion et cent lectures déjà envoyées. Les types générés refusent les écritures sans filtre, le regroupement de valeurs JSON et un appel Slack mal formé. Le test navigateur vérifie que le titre de la section Variables commence avant 270 px sur un écran de 360 × 800.
- **Tâches**. Les tests du planificateur couvrent le changement d’heure, la concurrence, le plafonnement des écritures et le maintien de la pause après une modification significative. Pour Stripe, ils couvrent aussi la devise absente ou ambiguë, le retrait du droit en cours de lecture, la reprise après expiration et l’abandon d’une ancienne réponse après publication. Les lectures externes et les tâches locales ont chacune leur file.

## Limites à garder visibles

- Les contrôles statiques et les réponses simulées ne garantissent pas la disponibilité du fournisseur, la délivrabilité d’un e-mail ou le bon fonctionnement de tous les parcours. Pour la première utilisation réelle, tester avec un destinataire et un compte maîtrisés.
- Les autorisations d’une API se règlent par action. Celles de Resend et S3 se règlent par expéditeur ou par bucket dans **Connexions → Accès des projets**. Les ressources existantes restent disponibles pour toute l’organisation tant qu’un administrateur ne restreint pas leur usage. Un retrait ne peut pas annuler un envoi déjà transmis.
- Le rôle « Utilisateur » donne accès aux fonctionnalités de l’app. Une vraie lecture seule devrait être imposée par le serveur pour toutes les écritures et les actions externes. Le code d’une page ne constitue pas un contrôle d’autorisation métier.
- Le relevé Stripe conserve le montant disponible dans une seule devise, en unités mineures. Un solde bancaire global demanderait d’autres sources. Un échec laisse la date et le montant précédents intacts. Les messages Slack restent déclenchés par une personne, car une interruption après l’envoi ne permet pas toujours de savoir si le message est arrivé.

## Comment mesurer l’usage réel

Sur les premiers projets volontaires, demander à un créateur, un administrateur et un collègue de réaliser le parcours sans aide. Relever le délai avant le premier aperçu utile, le nombre de renvois pour accès manquant, la réussite de la première action métier après publication et la reprise par une autre personne. Pour un tableau quotidien, vérifier aussi le dernier relevé attendu et l’état affiché après une indisponibilité. Ne pas enregistrer de contenu métier, de destinataire ni de secret pour cette mesure.
