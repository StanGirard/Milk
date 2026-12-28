# Connexion Google et invitations par e-mail

Les deux services sont facultatifs et se configurent côté serveur. Redémarrez
Milk après modification. Gardez les secrets dans le gestionnaire de secrets
du serveur. Désactivez la journalisation des corps, cookies, en-têtes
d’authentification et paramètres de la requête de retour OAuth sur le proxy.

## Invités d’une seule application

1. Dans **Studio → Services**, configurez [Resend](services.md#resend) pour
   l’application publiée. Vérifiez l’expéditeur avec **M’envoyer un test**.
   La configuration SMTP du portail reste indépendante.
2. Dans **Accès → Invités par e-mail**, autorisez le pseudo et l’adresse
   exacte de chaque personne (250 par application). Copiez le lien
   `/acces/<application>` et partagez-le. L’ajout seul n’envoie aucun e-mail.
3. L’invité saisit son adresse, ouvre le dernier lien reçu sous 15 minutes
   et confirme la connexion. La session dure 12 heures. Chaque adresse
   reçoit au plus un lien par minute. Ces envois comptent dans le quota
   de l’application, même si celle-ci n’utilise pas `milk.email.send`.

Un invité utilise exclusivement la version en ligne. Il peut lire et modifier
les tables partagées et utiliser les fichiers d’équipe. Ses données personnelles
sont distinctes de celles des membres et de tout compte Milk avec la même
adresse. Vérifiez les données partagées avant de lui ouvrir l’accès.
L’invité n’a pas accès au Studio, à la messagerie de l’app, aux connexions
externes ou à l’organisation. Le SDK lui fournit sa propre identité.

La révocation retire l’accès aux prochaines requêtes et invalide liens et
sessions. Les données déjà affichées sur un appareil restent lisibles. Les
contributions restent dans l’application. Une nouvelle invitation crée une
nouvelle identité. La mise en pause de Resend déconnecte les invités. Un
transfert de propriété supprime la liste des autorisations.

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

Hors invitation, la première connexion crée une organisation indépendante.
Les applications utilisent la session du portail. Dans **Studio → Accès**,
le propriétaire peut ouvrir une application à toute l’organisation ou
accorder des droits individuels. L’application peut lire le profil du
membre avec `milk.auth.getUser()`. Elle ne reçoit aucun jeton Google.
Une adresse déjà utilisée avec un mot de passe ne permet pas de relier les
comptes. Les connexions suivantes utilisent l’identifiant stable Google.
Quand Google confirme un changement d’adresse, Milk conserve les accès et
met à jour l’adresse. Si elle appartient déjà à un autre compte Milk, la
connexion échoue et les deux comptes restent distincts.
Fermer les inscriptions laisse les comptes Google actifs se reconnecter.
Une personne invitée peut créer son compte Google directement dans
l’organisation qui l’invite, même si les inscriptions sont fermées. Un
compte existant accepte explicitement l’invitation après connexion. Un compte
désactivé partout rejoint directement l’organisation qui l’invite.

Le portail envoie `POST /api/auth/google` avec un objet JSON et ouvre le champ
`url` de la réponse. Pour une invitation, conservez le jeton dans l’onglet
le temps de la connexion et joignez-le au POST vers Milk avec
`{"returnTo":"/join","invitation":"<jeton>"}`. Milk associe son empreinte
à cette demande. Le jeton reste absent des paramètres envoyés à Google. Le retour Google doit pouvoir
arriver par navigation GET intersite sur le chemin exact ci-dessus. Conservez
les contrôles d’hôte et les protections d’origine des POST. Enregistrez
`registerIdentity` avec les fonctions d’autorisation de Milk et la même
origine, le même pool et le même secret que le portail. Ne montez aucun
gestionnaire HTTP générique de Better Auth.

## Choisir un relais d’envoi

Définissez `MILK_EMAIL_FROM` avec une adresse d’expéditeur vérifiée.
Sélectionnez un seul fournisseur. Laissez les variables de l’autre vides.
Les applications ne reçoivent ni la configuration, ni un accès libre au
relais. Le serveur compose les messages d’invitation et de récupération.

### SMTP

Renseignez `MILK_SMTP_HOST` avec un nom d’hôte sans protocole.
Le port 465 utilise TLS dès la connexion. Les autres ports, par exemple
`MILK_SMTP_PORT=587`, exigent STARTTLS. Milk vérifie le certificat.
Fournissez à la fois `MILK_SMTP_USER` et `MILK_SMTP_PASSWORD` si le relais
exige une connexion. Pour un relais privé autorisé par le réseau,
laissez les deux champs vides. Vérifiez que l’hébergeur autorise le port
sortant choisi.

### API HTTPS

Définissez `RESEND_API_KEY` avec une clé d’envoi dédiée. Par défaut, Milk utilise
`https://api.resend.com/emails`. Pour un service compatible auto-hébergé,
définissez `MILK_EMAIL_ENDPOINT` avec l’URL HTTPS complète de son point
d’envoi. Ce service reçoit la clé, l’adresse du destinataire et le lien
privé. Utilisez une clé dédiée et un service de confiance qui respecte
l’en-tête `Idempotency-Key`. Désactivez le suivi des liens.

### Quand un envoi échoue

Le journal du serveur indique `E-mail not sent` avec le code du relais, par
exemple `EAUTH, HTTP or SMTP 535` pour un mot de passe refusé. Il ne contient ni
le destinataire, ni le lien, ni la réponse du relais. Au démarrage,
`E-mail disabled` signale un expéditeur défini avec des réglages incomplets ou
contradictoires.

## Invitations

Créer une invitation ne déclenche aucun envoi. Après création avec une
adresse, l’administrateur qui l’a créée peut demander explicitement l’envoi
par `POST /api/invites/email` avec les champs JSON `token` et `email`.
Le lien à copier reste disponible même si l’envoi échoue. Le jeton se trouve
dans le fragment du lien et reste à usage unique. **Équipe → Invitations**
liste les liens actifs pendant 24 heures au maximum. Vous pouvez les
révoquer. La mention **E-mail envoyé** confirme que le relais a accepté
le message. Elle ne confirme pas la réception dans la boîte du destinataire.

## Mot de passe oublié

Lorsque la messagerie est configurée, le lien **Mot de passe oublié ?**
apparaît à la connexion. La réponse reste identique pour toute adresse
valide. Seuls les comptes avec mot de passe ayant au moins une adhésion
active reçoivent un lien `/reset#token=…`. Le portail retire le fragment de
l’adresse dès l’ouverture. Le lien expire après 15 minutes. Milk limite
les demandes et ne crée qu’un lien par minute et par compte.

Une réinitialisation réussie révoque les sessions, les jetons CLI et les
autres liens de récupération du compte dans toutes les organisations.
Reconnectez-vous et créez de nouveaux jetons pour les terminaux concernés.
Un membre connecté via Google utilise le parcours de récupération de Google.
