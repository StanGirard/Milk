# Trésorerie

Le solde disponible Stripe en euros répond à une seule question. Combien
était disponible lors du dernier relevé réussi ? Le montant principal, la
date et les écarts calendaires ont priorité. Le soleil sur la colline marque
le relevé du matin. Le dessin ne code aucune valeur financière.

## Lecture

- Le solde vient de `releves`, une table interne de type `report`. Chaque
  observation porte un montant entier en centimes et le code `eur`. Aucun
  bouton de saisie. Seule la tâche `matin` alimente cette vue.
- À 8 h à Paris, la date attendue change, y compris au passage à l’heure
  d’été ou d’hiver. L’écran signale un retard et conserve le montant daté.
- L’application lit les 400 derniers relevés et montre le dernier de chaque
  journée. La courbe laisse des trous si des journées manquent. Un montant
  nul est différent d’un jour absent. Les flèches du clavier explorent les
  points et le journal propose cinq jours par page.
- L’aperçu et le développement utilisent 90 jours synthétiques en mémoire.
  La version publiée ne montre jamais ces exemples. Une base vide propose
  le premier lancement dans **Studio → Tâches**.

## Mise en service

1. Créer un brouillon. Relier la lecture du solde Stripe depuis **Variables**
   ou autoriser le projet dans **Connexions**. Le modèle standard emploie
   `stripe_solde`. Pour une autre action, garder son nom identique dans
   `services.api`, la tâche et les réponses simulées.
2. Choisir la copie manuelle ou une opération Slack. Dans le second cas,
   le modèle inclut dans `web/delivery.js` un appel à la seule action choisie.
   Vérifier le canal configuré avec le responsable de cette connexion.
3. Publier. Lancer `matin` une fois et vérifier la devise et le montant avec
   le titulaire du compte. Activer ensuite la tâche pour les jours suivants.
4. Si un message a pu partir avant une coupure, vérifier le canal avant de
   recommencer. Le bouton bloque les doublons pendant la session du tableau.
   Un autre navigateur ou un rechargement ne partage pas cette protection.

Le solde disponible Stripe exclut les autres comptes et les sommes en attente.
Les montants des dates manquantes ne doivent jamais être extrapolés.
Pour changer de compte ou de devise, créer une nouvelle série et adapter
l’unité, le formatage et les comparaisons avant toute publication.
