# Confier une modification à un agent local

Pour créer ou modifier une application sans dossier local, [connectez votre agent par MCP](mcp.md). Cette page concerne un projet présent sur votre ordinateur.

Ouvrez le dossier contenant `milk.yaml` avec votre outil habituel. Pour reprendre une application publiée, utilisez les commandes de **Studio → Code** dans un dossier neuf. Inspectez les sources avant de les exécuter. La [connexion CLI](quickstart.md#publier-et-partager) se fait dans votre terminal. Gardez jetons et données privées hors de la conversation.

Avec la CLI 1.6, vérifiez l’organisation cible avec `milk whoami --json` et retrouvez ses applications accessibles avec `milk apps --json`. Le jeton garde la même organisation quand vous changez d’équipe dans le navigateur. Pour partir d’un exemple, `milk create signal mon-journal --json` publie immédiatement une copie privée et renvoie la commande de récupération des sources. Pour travailler uniquement en local, utilisez `milk init`.

Pour exploiter un chiffre publié par une autre application, ouvrez le dossier du projet destinataire. `milk exchanges --json` liste les opérations proposées à ce projet. Les propriétaires peuvent autoriser les usages dans **Studio → Échanges**. Retrouvez [le parcours complet](echanges.md) et les exemples isolés pour les brouillons.

## Préparer un tableau de bord à valider

Pour [actualiser les données chaque heure](dashboard.md), lancez `milk jobs <app> --json`. Préparez une tâche `api_snapshot` ou un calcul JavaScript `script` et une table `report` par source. Vérifiez les paramètres avec `milk check --connected --json` puis enregistrez le brouillon. Le propriétaire peut tester la tâche dans le Studio. Consultez `milk jobs <url-de-l-aperçu> --json` ou `get_app` avec le bon `revisionId`. Signalez les échecs et les tests manquants avant publication. Le propriétaire choisit les accès, publie puis active la tâche.

Pour essayer un flux complet, donnez cette consigne à un agent déjà connecté à l’organisation souhaitée.

> Crée un brouillon privé avec `milk create comptoir ventes --draft --json`. Reprends cette proposition dans un dossier neuf. Ajoute au journal un filtre sur le montant minimal et garde les valeurs en centimes. Teste le seuil exact, le résultat vide, la navigation au clavier et la vue à 390 px. Exécute `milk check --strict --json` et corrige les problèmes. Vérifie les fichiers avec `milk deploy --dry-run --json`, puis envoie un nouveau brouillon avec `milk deploy --draft --json`. Donne-moi son URL, sa révision et les contrôles restants. Laisse la publication, la planification et les envois réels à ma charge.

Pour modifier une proposition précise, copiez la commande de **Studio → Versions → Reprendre ce brouillon avec un agent**. L’adresse de l’aperçu identifie le code exact, même si d’autres propositions ont suivi. Demandez à l’agent de consulter `milk status --json` après votre essai pour retrouver les erreurs remontées par le navigateur.

## Exemple à donner à l’agent

> Dans cette application Milk, ajoute un filtre « Cette semaine » aux échéances. Garde le style existant, le schéma et les droits. Vérifie les dates limites et la liste vide sur téléphone et ordinateur avec des données fictives. Reconstruis le site si nécessaire. Montre-moi les changements et la liste de fichiers de `milk deploy --dry-run --json`. Arrête-toi avant tout envoi.

`milk init` crée un fichier `AGENTS.md` avec les règles de Milk, les tables, le SDK et les limites du lecteur. La commande `milk guide` affiche le même texte dans n’importe quel projet. Pour une nouvelle application, décrivez le geste principal, les personnes concernées et ce que chacune doit voir des données des autres.

> Lance `milk guide`, puis crée une application Milk `permanences`. L’équipe technique y note les demandes des clients et les clôt. Tout le monde voit les mêmes demandes, triées par échéance. Remplis `DESIGN.md` avant de dessiner. Teste avec `milk dev` sur téléphone et ordinateur, avec une liste vide puis longue. Corrige les `warnings` de `milk deploy --dry-run --json` et arrête-toi avant tout envoi.

L’agent travaille sur les fichiers locaux. Milk conserve les sources sélectionnées à chaque publication. Un autre éditeur peut donc reprendre le travail avec son propre outil. Pour proposer une version, suivez le [parcours de révision](quickstart.md#reprendre-et-réviser).

Le lecteur Milk bloque la soumission avant `onSubmit`. Utilisez des champs étiquetés et un bouton `type="button"` avec `onClick={save}` en React ou `button.addEventListener("click", save)` en JavaScript. Dans `save`, vérifiez `form.reportValidity()` avant d’enregistrer. Gérez les raccourcis dans l’application et testez le bouton avec Tab puis Entrée ou Espace.

## Charger les guides dans le projet

Utilisez `milk skills --project codex` ou `milk skills --project claude` depuis le projet. Les cinq guides couvrent la création, le design, les données, les services et les vérifications. Consultez-les avec `milk skills` puis, par exemple, `milk skills milk-design`. Pour installer le serveur et les guides ensemble, consultez le [plugin Codex](mcp.md). Le [guide unique](../skills/milk/SKILL.md) reste disponible.

Avec `milk blocks --json`, repérez le composant adapté et ses dépendances. Essayez `milk add record-form table --dry-run` puis demandez à l’agent de lier le formulaire à une table du projet. Voir les [fiches dynamiques et les exemples Vite](front.md).
