# Comptoir

Un tableau de bord de ventes pour l’équipe. Le premier écran compare deux
périodes de même durée. La courbe se lit à la souris, au doigt ou au clavier.
L’anneau donne le chiffre d’affaires par canal. Le journal ouvre chaque
vente dans un formulaire de correction. Les relevés conservent les cumuls
observés avant les corrections ultérieures.

- Le bleu indique la période observée. La courbe en pointillé donne la
  précédente. Le vert et le rouge complètent les signes des variations.
- Les montants sont saisis en euros et conservés en centimes. Le jour
  civil et l’horaire du relevé suivent Europe/Paris.
- Les exemples restent en mémoire, en lecture seule. La première vente
  enregistrée bascule sur les données partagées. Le bouton « Voir l’exemple »
  permet de revenir à la démonstration sans modifier les ventes.
- Le lien sous la courbe ouvre les ventes du jour sélectionné. Les flèches
  du clavier, le survol et le toucher déplacent le repère. Le journal filtre
  par date et par canal.
- **Préparer le bilan** fige les totaux de la période, leur évolution,
  le meilleur jour et la répartition par canal. Le message affiche uniquement
  ces agrégats. Les libellés des ventes restent dans l’application.
  Avec un expéditeur Resend actif dans Studio → Services, le membre peut
  se l’envoyer après relecture. Le brouillon simule cet envoi. Les données
  fictives restent en lecture seule.
- Les lignes visibles sont paginées. Les totaux et les répartitions sont
  calculés côté serveur. Un abonnement à la table affichée relance les
  lectures. Une correction vérifie que les valeurs précédentes sont intactes.
- Activez la tâche **releve** dans Studio après la publication. Elle enregistre
  chaque matin à 6 h le montant total et le nombre de ventes cumulés depuis
  le début. Une exécution manuelle produit également une ligne.
- Les ventes et les relevés sont des tables partagées et modifiables par
  les utilisateurs de l’application. Utilisez Comptoir pour un suivi interne.
  Conservez les justificatifs et le registre comptable dans votre système dédié.

Les fichiers `web/comparison.js` et `web/comparison.css` proviennent du
bloc `@milk/comparison`, sous licence MIT. On peut les adapter dans la copie.
Les tests de présentation utilisent des données fictives indépendantes du serveur.
MIT License

Copyright (c) 2026 Milk contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
