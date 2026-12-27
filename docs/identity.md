# Connexion Google et invitations par e-mail

Les deux services sont facultatifs et se configurent côté serveur. Redémarrez
Milk après modification. Gardez les secrets dans le gestionnaire de secrets
du serveur. Désactivez la journalisation des corps, cookies, en-têtes
d’authentification et paramètres de la requête de retour OAuth sur le proxy.

## Google

1. Initialisez Milk avec le premier administrateur et appliquez la migration
   des organisations. Configurez un client OAuth Google de type Application Web.
2. Autorisez exactement l’origine publique de Milk suivie de
   `/api/auth/callback/google`, par exemple
   `https://milk.example/api/auth/callback/google`. Utilisez HTTPS en production.
   Les domaines des applications ne sont pas des origines de connexion.
3. Définissez `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET`. Pour ouvrir
   la création de comptes, définissez aussi `MILK_SIGNUP_ENABLED=true`.
   Cette option ouvre les inscriptions de toute l’installation.

La première connexion crée une organisation personnelle indépendante.
Une adresse déjà utilisée avec un mot de passe ne permet pas de relier les
comptes. Les connexions suivantes utilisent l’identifiant stable Google.
Quand Google confirme un changement d’adresse, Milk conserve les accès et
met à jour l’adresse. Si elle appartient déjà à un autre compte Milk, la
connexion échoue et les deux comptes restent distincts.
Fermer les inscriptions laisse les comptes Google actifs se reconnecter.
Pour rejoindre une autre organisation, acceptez son invitation après connexion.

Le portail envoie `POST /api/auth/google` avec un objet JSON et ouvre le champ
`url` de la réponse. Pour une invitation, conservez le jeton dans l’onglet
et envoyez uniquement `{"returnTo":"/join"}`. Le retour Google doit pouvoir
arriver par navigation GET intersite sur le chemin exact ci-dessus. Conservez
les contrôles d’hôte et les protections d’origine des POST. Enregistrez
`registerIdentity` avec les fonctions d’autorisation de Milk et la même
origine, le même pool et le même secret que le portail. Ne montez aucun
gestionnaire HTTP générique de Better Auth.

## Invitations

Définissez `RESEND_API_KEY` avec une clé d’envoi et `MILK_EMAIL_FROM` avec
une adresse d’expéditeur vérifiée. Par défaut, Milk utilise
`https://api.resend.com/emails`. Pour un service compatible auto-hébergé,
définissez `MILK_EMAIL_ENDPOINT` avec l’URL HTTPS complète de son point
d’envoi. Ce service reçoit la clé, l’adresse du destinataire et le lien
privé. Utilisez une clé dédiée et un service de confiance qui respecte
l’en-tête `Idempotency-Key`. Désactivez le suivi des liens.

Créer une invitation ne déclenche aucun envoi. Après création avec une
adresse, l’administrateur qui l’a créée peut demander explicitement l’envoi
par `POST /api/invites/email` avec les champs JSON `token` et `email`.
Le lien à copier reste disponible même si l’envoi échoue. Le jeton se trouve
dans le fragment du lien et reste à usage unique.
