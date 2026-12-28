import { useEffect, useState } from "react";
import { RequestError } from "./api.js";

const details: Record<string, string> = {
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
  // Consumers remount with their resource (route, table or revision).
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    if (!keep) setData(undefined);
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
  return { data, error, retry: () => setAttempt((n) => n + 1) };
}
