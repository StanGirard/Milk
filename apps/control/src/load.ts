import { useEffect, useState } from "react";
import { RequestError } from "./api.js";

const details: Record<string, string> = {
  INVALID_EDIT: "Ce fichier ne peut pas être modifié dans le Studio. Ouvrez la source du projet et reconstruisez l’application.",
  INVALID_MANIFEST: "Vérifiez milk.yaml. Conservez l’adresse et le répertoire de l’application.",
  SCHEMA_FILE_CONFLICT: "Le nouveau schéma doit avoir un fichier distinct des exemples et de l’interface.",
  TABLE_EXISTS: "Cette table existe déjà. Choisissez un autre nom.",
  TABLE_NOT_FOUND: "Cette table n’existe plus dans la révision choisie.",
  COLUMN_EXISTS: "Ce nom de colonne est déjà utilisé dans cette table.",
  COLUMN_LIMIT: "Cette table n’a plus de place pour de nouvelles colonnes.",
  APP_NOT_CONNECTED: "Accès manquant. Le propriétaire de l’application source doit autoriser l’échange.",
  APP_CONTRACT_CHANGED: "L’opération ou ses autorisations ont changé. Ouvrez Échanges pour mettre à jour le brouillon.",
  APP_MODE: "Cet usage n’est pas autorisé pour cette opération.",
  APP_UNAVAILABLE: "L’autre application ne peut pas répondre pour le moment.",
  APP_CARD_UNAVAILABLE: "L’ajout automatique demande une page HTML avec le SDK Milk. Vous pouvez utiliser l’opération depuis le code.",
  APP_CARD_CHANGED: "La carte ou son fichier a été personnalisé. Vérifiez le code dans l’éditeur avant de le remplacer.",
  APP_FIXTURE_INVALID: "Vérifiez les données d’exemple dans milk/fixtures.json.",
  APP_FIXTURE_MISSING: "Ajoutez une réponse fictive dans Échanges pour tester ce brouillon.",
  APP_INPUT: "Vérifiez les champs attendus pour cette opération.",
  APP_IDEMPOTENCY_CONFLICT: "Cette référence correspond à un autre envoi. Vérifiez le premier envoi.",
  APP_RATE_LIMIT: "Trop d’appels pour cet échange. Réessayez plus tard.",
  INVALID_EXPORT: "Vérifiez la table partagée et les colonnes choisies.",
  JOB_TEST_CHANGED: "La version, la connexion ou le dernier test a changé. Actualisez les tests avant tout nouvel envoi.",
  JOB_CONFIRM_POST: "Confirmez l’envoi de cette requête POST au fournisseur.",
  INVALID_JOB: "Vérifiez les colonnes, l’horaire et le code de la tâche.",
  JOB_BUSY: "Un relevé est en cours. Consultez le journal dans quelques instants.",
  API_CONTRACT_CHANGED: "La destination ou les paramètres d’une action ont changé. Vérifiez le nouveau contrat et préparez un brouillon.",
  LAST_DRAFT: "Gardez ce dernier brouillon ou supprimez le projet entier depuis Accès.",
  DELETE_FAILED: "Impossible de supprimer la base de données. L’application est conservée. Réessayez dans un instant.",
  API_NOT_CONNECTED: "Une action requise attend une autorisation. Ouvrez Connexions dans le Studio et vérifiez les accès de l’équipe.",
  API_KEY: "Vérifiez le format du jeton de service.",
  API_KEY_REQUIRED: "Le service ou l’en-tête change. Ajoutez une nouvelle clé pour confirmer cette destination.",
  API_LIMIT: "Limite de 24 connexions atteinte. Retirez une connexion inutilisée.",
  API_NAME_TAKEN: "Cet identifiant sert déjà à une autre action. Choisissez un autre nom ou un autre préfixe.",
  API_ACCESS: "Le fournisseur a refusé la clé. Vérifiez sa validité et ses droits de lecture.",
  API_FORMAT: "La réponse reçue ne correspond pas au format attendu. Vérifiez la configuration du service.",
  API_UPSTREAM: "Le fournisseur n’a pas confirmé la demande. Vérifiez la configuration avant de réessayer.",
  API_WRONG_DESTINATION: "La clé ne correspond pas au fournisseur choisi. Utilisez la fiche du service concerné.",
  API_RATE_LIMIT: "Le service a reçu trop d’appels. Patientez avant de réessayer.",
  API_SENSITIVE_SETTING: "Un champ public semble contenir une clé. Utilisez uniquement le champ prévu pour le secret.",
  API_UNKNOWN_TOOL: "Choisissez une opération déjà approuvée sur ce serveur MCP.",
  SLACK_CHANNEL: "Vérifiez l’identifiant du canal et invitez le bot dans Slack.",
  SLACK_SCOPE: "Le bot a besoin du droit chat:write. Vérifiez les permissions dans Slack.",
  SLACK_TOKEN: "Slack n’a pas reconnu le bot. Vérifiez le jeton du bot installé dans votre espace.",
  CONFIG_CHANGED: "La configuration a changé. Actualisez cette page avant de continuer.",
  SECRET_NAME: "Choisissez un nom de secret distinct de sa valeur.",
  SECRET_CONFLICT: "Ce nom existe déjà ou la limite de 64 secrets est atteinte. Vérifiez aussi les variables publiques.",
  SECRET_MISSING: "Ce secret n’est plus disponible ici. Actualisez le projet.",
  SECRET_DESTINATION: "Ce secret est réservé à une autre destination. Créez un secret distinct pour ce service.",
  SECRET_TYPE: "Le format du secret ne convient pas à ce service. Vérifiez la clé ou la paire de clés S3.",
  SECRET_IN_USE: "Détachez d’abord ce secret des connexions qui l’utilisent.",
  ACCOUNT_CHANGED: "L’espace Slack ou le mode de la clé Stripe a changé. Vérifiez la destination et confirmez avant de réessayer.",
  VARIABLE_NAME: "Utilisez des majuscules, chiffres et tirets bas. Commencez par une lettre.",
  VARIABLE_CONFLICT: "Ce nom existe déjà ou la limite de 64 variables est atteinte. Actualisez pour vérifier.",
  VARIABLE_SENSITIVE: "Cette donnée semble secrète. Utilisez « Ajouter un secret » pour éviter de l’exposer à toute l’app.",
  DISCONNECTED: "Cet accès doit être reconnecté. Vérifiez la destination et remplacez la clé.",
  UNSAFE_ENDPOINT: "Utilisez une adresse HTTPS publique, sans identifiant ni paramètre.",
  BUCKET_MISSING: "Ce bucket d’équipe a été retiré. Choisissez à nouveau le stockage dans Studio.",
  BUCKET_CONFLICT: "Bucket déjà enregistré ou limite de 20 buckets atteinte.",
  SENDER_REQUIRED: "Publiez une première version et activez un expéditeur Resend.",
  GUEST_CONFLICT: "Adresse déjà autorisée ou limite de 250 invités atteinte.",
  SENDER_CONFLICT: "Adresse déjà enregistrée ou limite de 20 expéditeurs atteinte.",
  SENDER_MISSING: "Cet expéditeur a été retiré. Actualisez la liste et choisissez-en un autre.",
  RESEND_KEY: "Resend a refusé la clé. Vérifiez sa valeur et ses droits d’envoi.",
  RESEND_KEY_INACTIVE: "Cette clé est inactive. Remplacez-la par une clé active dans Resend.",
  RESEND_KEY_SUSPENDED: "Cette clé est suspendue. Consultez le support de Resend.",
  RESEND_TOO_MANY_DOMAINS: "Plus de 1 000 domaines. Utilisez une clé Resend limitée à l’envoi depuis le domaine choisi.",
  RESEND_DAILY_LIMIT: "Quota journalier Resend atteint. Vérifiez la consommation du compte ou attendez le renouvellement.",
  RESEND_MONTHLY_LIMIT: "Quota mensuel Resend atteint. Vérifiez la consommation du compte ou attendez le renouvellement.",
  RESEND_LIMIT: "Trop de requêtes chez Resend. Patientez avant de réessayer.",
  RESEND_SENDER: "Vérifiez le domaine d’envoi et les destinataires autorisés dans Resend.",
  RESEND_UNAVAILABLE: "Resend ne répond pas. Réessayez dans quelques instants.",
  UNVERIFIED_DOMAIN: "Choisissez un domaine vérifié et autorisé à envoyer des e-mails dans Resend.",
  EMAIL_QUOTA: "Limite atteinte. Milk autorise 10 essais par minute et par membre, et 500 sur 24 h par app et par expéditeur d’équipe.",
  INVALID_ENDPOINT: "Utilisez l’adresse HTTPS publique du service S3, sans chemin ni nom de bucket.",
  S3_EXISTS: "Ce bucket existe déjà. S’il vous appartient, choisissez « Bucket existant » pour le connecter.",
  S3_CREATE_DENIED: "AWS refuse la création. Vérifiez la région et les droits de la clé pour créer un bucket.",
  S3_CREATE_UNKNOWN: "AWS n’a pas confirmé le résultat. Vérifiez ce nom dans S3 avant de réessayer.",
  S3_UNAVAILABLE: "Le service S3 ne répond pas. Vérifiez l’adresse et la région.",
  S3_ACCESS: "Vérifiez le bucket, la région et les droits de lecture, d’écriture et de suppression de la clé S3.",
  BUCKET_IN_USE: "Des fichiers utilisent encore ce bucket. Reconnectez-le ou retirez-les avant de changer de stockage.",
  NOT_CONFIGURED: "Enregistrez une clé avant d’activer ce service.",
  OBJECT_MISSING: "Le fichier de vérification est introuvable. Vérifiez les permissions S3.",
  SERVICE_DISABLED: "Ce service est en pause.",
};
export function message(reason: unknown) {
  if (reason instanceof RequestError) {
    if (reason.code && Object.hasOwn(details, reason.code)) return details[reason.code];
    switch (reason.status) {
      case 400:
        return "Vérifiez les champs et les autorisations demandées.";
      case 401:
        return "Session expirée. Reconnectez-vous.";
      case 403:
      case 404:
        return "Accès refusé ou ressource indisponible.";
      case 409:
        return "Conflit avec la version actuelle. Actualisez et vérifiez les changements avant de réessayer.";
      case 429:
        return "Trop de requêtes. Patientez un instant.";
    }
  }
  if (reason instanceof TypeError) return "Connexion interrompue. Vérifiez le réseau et réessayez.";
  return "Service indisponible. Réessayez dans un instant.";
}

// With keep, a refresh leaves the current content (and focus) in place until it completes.
export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>, { keep = false } = {}) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  function retry() {
    // Drop stale actions in the same commit that announces a saved change.
    // Clearing them in the fetch effect leaves the old revision clickable.
    if (!keep) setData(undefined);
    setError("");
    setAttempt(n => n + 1);
  }
  // Consumers remount with their resource (route, table or revision).
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    load(signal).then(
      (result) => {
        if (!signal.aborted) setData(result);
      },
      (reason) => {
        if (signal.aborted) return;
        setData(undefined);
        setError(message(reason));
      },
    );
    return () => controller.abort();
  }, [attempt]);
  return { data, error, retry };
}
