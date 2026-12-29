import type { JobDiagnostic, JobProblem, JobResult } from "../../../../packages/core/src/index.js";

const messages: Record<JobProblem, string> = {
  TOO_MANY_ROWS: "Plus de 1 000 lignes ciblées. Affinez le filtre.",
  JOB_TIMEOUT: "Temps de calcul dépassé. Réduisez le volume de données ou vérifiez les boucles.",
  JOB_ACCESS: "Accès modifié. Vérifiez les droits dans Connexions ou Échanges.",
  JOB_BUSY: "Plusieurs calculs sont déjà en cours. Patientez un instant.",
  JOB_INPUT: "Requête refusée. Vérifiez le chemin et les paramètres de l’API.",
  JOB_FIELDS: "Réponse incomplète ou incompatible. Vérifiez les chemins JSON et les types.",
  JOB_SIZE: "Le relevé dépasse 64 Kio. Sélectionnez moins de champs ou résumez la réponse avec un script.",
  JOB_SOURCE_SIZE: "La source dépasse 1 Mio. Limitez les lignes ou les colonnes lues.",
  JOB_TOO_LARGE: "La réponse dépasse 1 Mio. Réduisez le nombre de résultats demandés à l’API.",
  JOB_GRAPHQL: "GraphQL a signalé des erreurs. Vérifiez la requête et les droits sur les champs demandés.",
  JOB_RPC: "Le serveur JSON-RPC a signalé une erreur. Vérifiez l’outil et ses paramètres.",
  JOB_SCRIPT: "Le script a échoué. Vérifiez le code, la mémoire et les valeurs renvoyées.",
  JOB_RETURN: "Le script doit renvoyer un objet JSON avec les colonnes de la table de relevés.",
  JOB_OUTCOME_UNKNOWN: "Résultat inconnu. Vérifiez le service avant de relancer.",
  JOB_SENT: "Requête envoyée, réponse inutilisable. Vérifiez le service avant de relancer.",
  JOB_CURRENCY: "Solde indisponible pour cette devise.",
  JOB_RATE_LIMIT: "Quota atteint. Réessayez plus tard.",
  JOB_AUTH: "Le fournisseur a refusé la clé. Vérifiez l’en-tête et les droits de lecture.",
  JOB_FORMAT: "Réponse illisible ou sensible. Vérifiez le format JSON et les champs renvoyés.",
  JOB_PROVIDER: "Source indisponible. Dernier relevé conservé.",
  JOB_FAILED: "Calcul impossible. Vérifiez la tâche et le schéma de la table.",
  JOB_HTTP_400: "HTTP 400 · Vérifiez le chemin et les paramètres de la requête.",
  JOB_HTTP_404: "HTTP 404 · Vérifiez le chemin de l’API et l’accès à cette ressource.",
  JOB_HTTP_405: "HTTP 405 · Le serveur refuse cette méthode. Vérifiez GET ou POST.",
  JOB_HTTP_406: "HTTP 406 · Format refusé. Dans Connexions, essayez « JSON et flux d’événements (SSE) ».",
  JOB_HTTP_415: "HTTP 415 · Le serveur refuse le type de contenu. Vérifiez qu’il accepte du JSON.",
  JOB_HTTP_422: "HTTP 422 · Le serveur ne peut pas traiter les paramètres. Vérifiez les champs obligatoires.",
};

export function jobMessage(code: string) {
  return Object.hasOwn(messages, code) ? messages[code as JobProblem] : messages.JOB_FAILED;
}

const kinds: Record<string, string> = {
  number: "nombre", boolean: "booléen", text: "texte", json: "JSON", array: "liste", object: "objet",
  missing: "champ absent", null: "valeur nulle",
};
export function describeResult(result: JobResult) {
  if (result.ok) return result.rows + (result.rows === 1 ? " ligne prévue" : " lignes prévues") + " · " + result.columns.join(", ");
  return describeFailure(result.error, result);
}

export function describeShape({ kind, count }: NonNullable<JobDiagnostic["excerpt"]>[number]) {
  if (count === undefined) return kinds[kind];
  const unit = kind === "array" ? "élément" : "champ";
  return kinds[kind] + " · " + count.toLocaleString("fr-FR") + " " + unit + (count > 1 ? "s" : "");
}

export function describeFailure(code: string, result: JobDiagnostic) {
  if (result.size) {
    const { bytes, limit } = result.size;
    return "JOB_SIZE · Relevé de " + bytes.toLocaleString("fr-FR") + " octets pour une limite de " +
      limit.toLocaleString("fr-FR") + " octets (64 Kio). Sélectionnez moins de champs ou résumez la réponse avec JavaScript.";
  }
  if (result.fault) {
    const hint = {
      TypeError: "Vérifiez le type des valeurs et les champs absents.",
      ReferenceError: "Vérifiez les noms des variables. Utilisez data ou rows pour lire la source.",
      RangeError: "Vérifiez les limites de vos calculs et les appels récursifs.",
      Error: "Le script a levé une erreur.",
    };
    return "JavaScript · ligne " + result.fault.line + " · " + hint[result.fault.type];
  }
  if (!result.detail) return jobMessage(code);
  const { column, path, expected, actual } = result.detail;
  const target = path && path !== column ? path + " → " + column : column;
  return "JOB_FIELDS · " + target + " · Type attendu « " + kinds[expected] + " » · Reçu « " + kinds[actual] + " »";
}
