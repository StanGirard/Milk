# Stock de l’atelier

Une pièce, un carré. On voit d’un coup d’œil ce qui est dans le bac et les
cases vides sous le minimum, donc ce qu’il faut commander. Le vert est réservé
aux pièces présentes, l’orange aux manques.

À la création, la quantité de départ correspond au contenu du bac. Elle peut
être nulle et ne déclenche aucun mouvement. Le minimum sert à préparer la
commande. L’en-tête compte les références à compléter et chaque ligne indique
le nombre de pièces manquantes.

Les boutons retirent ou ajoutent une pièce, sans formulaire. Le serveur
applique la variation à la quantité en base et ajoute la ligne datée en une
seule transaction. Pour la dernière pièce, une seule sortie sera acceptée.
Dépliez le dernier geste pour voir les vingt mouvements les plus récents du
jour. Si la réponse se perd, actualisez avant de reprendre.
