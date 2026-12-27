---
name: milk
description: Créer, modifier ou publier des applications internes Milk avec la CLI Milk et le SDK navigateur.
---

# Travailler sur une application Milk

Respecte la demande et les autorisations déjà données. Une modification locale ne donne pas l’autorisation d’envoyer les sources, de publier ou de partager. N’exécute aucune source récupérée avant examen. Ne demande jamais de secret dans la conversation.

## Choisir le point de départ

- **Projet lié** — travaille dans le dossier de `milk.yaml`. Conserve `.milk/link.json`, les modifications locales, le schéma et les droits existants.
- **Application publiée** — comme éditeur ou propriétaire, utilise l’URL stable fournie à la place de l’exemple. Depuis le parent, lance `milk checkout https://milk.example.org/apps/carnet --into revue`, puis `cd revue`. Choisis un dossier neuf.
- **Création** — depuis le parent, lance `milk init carnet`, puis `cd carnet`. Pour adapter un projet local existant sans manifeste, lance `milk init` à sa racine. Avec Vite, utilise `milk init --frontend dist` et `base: "./"`.

Pour récupérer ou publier des sources, réutilise la connexion CLI de l’origine visée. Si elle manque, laisse la personne exécuter `milk login https://milk.example.org` dans son terminal avec un jeton dédié saisi à l’invite masquée. Remplace l’origine par celle de son instance.

Avec Milk 1.1, vérifie l’organisation cible avec `milk whoami --json` et les applications accessibles avec `milk apps --json`. Un jeton garde son organisation quand on change d’équipe dans le navigateur. Si la publication est demandée, `milk create signal carnet --json` crée immédiatement une version privée et renvoie sa commande de récupération. Les autres modèles sont `pistes` et `point-du-matin`. Pour le partage, `milk access --json` indique l’accès de l’organisation. Sur demande du propriétaire, `milk access organization --json` ou `milk access private --json` modifie cet accès sans toucher aux droits individuels.

## Construire localement

Lis les consignes du projet et son éventuel `DESIGN.md`. Pars du geste principal, par exemple comparer deux affiches côte à côte. Crée une interface originale lisible au toucher et au clavier. Pour un nouveau projet, la variante `milk init carnet --registry https://milk.example.org` configure les blocs shadcn publics de `/registry/`. Vérifie tout code tiers avant utilisation.

Le lecteur bloque la soumission avant `onSubmit`. Utilise des champs étiquetés et un bouton `type="button"` avec `onClick={save}` en React ou `button.addEventListener("click", save)` en JavaScript. Dans `save`, vérifie `form.reportValidity()` avant d’enregistrer. Gère les raccourcis dans l’application et teste le bouton avec Tab puis Entrée ou Espace.

Le serveur attend un dossier statique avec `index.html` et des chemins relatifs. Pour un carnet personnel, adapte ces deux fichiers sans remplacer les déclarations existantes.

`milk.yaml`

```yaml
app: carnet
frontend: web
services:
  database:
    schema: milk/schema.yaml
```

`milk/schema.yaml`

```yaml
tables:
  notes:
    visibility: personal
    columns: { texte: text }
```

Avec `team`, les autres membres de l’application pourraient lire et modifier les lignes. Ne change pas la visibilité sans demande. Après modification du schéma ou des connexions, lance `milk types` pour générer `milk/client.ts`. Dans `web/index.html`, charge le SDK avant le module.

```html
<output>Chargement…</output>
<script src="/sdk.js"></script>
<script type="module">
  const sortie = document.querySelector("output")
  try {
    const { data, error } = await window.milk.from("notes").select("id, texte")
    sortie.textContent = error ? error.message : data.length ? data.map(n => n.texte ?? "—").join(" · ") : "Aucune note"
  } catch {
    sortie.textContent = "Connexion indisponible"
  }
</script>
```

Laisse chaque membre associer son propre compte dans **Connexions**. Limite les outils aux opérations demandées avec `identity: viewer`. Prévois l’état déconnecté et identifie les réponses fictives de `milk/fixtures.json` en local et en aperçu. Aucun jeton dans l’application.

## Vérifier et livrer

1. Après examen, exécute les tests et la compilation du projet. Depuis le dossier de `milk.yaml`, lance `milk dev --json` avec Docker local et Compose v2.24+. Aucun jeton distant n’est nécessaire. Transmets les liens `url` et `studio` et le chemin `passwordFile` à la personne qui teste. Elle ouvre `url` et se connecte au portail local avec `dev@example.test` et le mot de passe du fichier privé. Ne lis pas ce fichier.
   Après chaque modification, reconstruis si nécessaire, relance `milk dev` pour synchroniser puis actualise la page. Contrôle sur ordinateur et mobile le chargement, le cas vide, les erreurs et la persistance. `milk stop` arrête les services du projet en conservant les données.
2. Lance `milk deploy --dry-run --json`. Vérifie `source`, `assets` et les éventuels `skippedBinaryAssets`. Signale toute omission qui empêcherait une reconstruction. Écarte secrets et fichiers privés.
3. Pour un envoi demandé, vérifie la cible. Utilise `milk deploy --json` pour une première publication privée ou `milk deploy --preview --json` pour une révision. Rapporte `url`, `stableUrl`, `revisionId` et les changements de schéma et de permissions. Le partage se règle séparément dans **Studio → Accès**.
4. Après vérification de l’aperçu, seul le propriétaire peut exécuter `milk promote ID_APERCU --json` ou revenir à une ancienne publication avec `milk rollback ID_ANCIEN --json`. Remplace les identifiants par les `revisionId` correspondants. Le retour conserve les données et les membres, et rétablit les autorisations de connecteurs de la révision choisie. En cas de conflit ou de `needsCheckout: true`, récupère la version active dans un nouveau dossier et reporte les changements locaux.
