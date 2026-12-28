import { z } from "zod";
import { useEffect, useState } from "react";
import {
  ApiErrorSchema,
  routes,
  type ApiError,
  type Input,
  type Operation,
  type Output,
} from "../../../../packages/core/src/index.js";
import { organizationHeaders, reportStatus, RequestError } from "../api.js";

// Local Milk also serves HTTP on localhost, which z.httpUrl() excludes.
// These links must belong to the current control origin in all environments.
const localLink = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = URL.parse(value);
  return url?.origin === location.origin && !url.username && !url.password;
});
const frame = routes.frame.output.extend({ url: localLink });
const activation = routes.promote.output.extend({ url: localLink });

export class FailureResponse extends RequestError {
  constructor(
    status: number,
    readonly error?: ApiError["error"],
  ) {
    super(status, error?.code);
  }
}

const details: Record<string, string> = {
  SENDER_REQUIRED: "Publiez une première version et activez un expéditeur Resend.",
  GUEST_CONFLICT: "Adresse déjà autorisée ou limite de 250 invités atteinte.",
  RESEND_KEY: "Resend a refusé la clé. Vérifiez sa valeur et ses droits d’envoi.",
  RESEND_LIMIT: "Resend a atteint sa limite d’envoi. Réessayez plus tard.",
  RESEND_SENDER: "Vérifiez votre expéditeur et le domaine autorisé dans Resend.",
  RESEND_UNAVAILABLE: "Resend ne répond pas. Réessayez dans quelques instants.",
  UNVERIFIED_DOMAIN: "Choisissez un domaine vérifié et autorisé à envoyer des e-mails dans Resend.",
  EMAIL_QUOTA: "Limite atteinte. Milk autorise 10 envois par minute et par membre, et 500 par jour et par app.",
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

export async function call<K extends Operation>(
  operation: K,
  params: Record<string, string>,
  input: Input<K>,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<Output<K>> {
  const route = routes[operation];
  const path = route.path.replace(/:(\w+)/g, (_, key: string) => {
    const value = params[key];
    if (!value || value === "." || value === "..") throw new FailureResponse(400);
    return encodeURIComponent(value);
  });
  const parsed = route.input.safeParse(input);
  if (!parsed.success) throw new FailureResponse(400);
  const scope = organizationHeaders();
  const search = operation === "data"
    ? new URLSearchParams(Object.entries(parsed.data).map(([k, v]) => [k, String(v)])).toString() : "";
  const response = await fetch(path + (search ? "?" + search : ""), {
    method: route.method,
    signal,
    cache: "no-store",
    // See request() in ../api.ts for the origin sent by Firefox and Safari.
    mode: "cors",
    redirect: "error",
    headers: {
      ...scope,
      ...(route.method === "GET" ? {} : { "Content-Type": "application/json", ...headers }),
    },
    body: route.method === "GET" ? undefined : JSON.stringify(parsed.data),
  });
  if (!response.ok) {
    if (!signal?.aborted) reportStatus(response.status, "X-Milk-Organization" in scope);
    const failure = ApiErrorSchema.safeParse(await response.json().catch(() => null));
    throw new FailureResponse(response.status, failure.data?.error);
  }
  const output =
    operation === "frame"
      ? frame
      : operation === "promote" || operation === "rollback" || operation === "starter" || operation === "createDraft"
        ? activation
        : route.output;
  return output.parse(await response.json()) as Output<K>;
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
