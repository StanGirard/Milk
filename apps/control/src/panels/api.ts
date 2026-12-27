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
import { organizationHeaders, RequestError, sessionEvents } from "../api.js";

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

export function message(reason: unknown) {
  if (reason instanceof RequestError) {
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
  const response = await fetch(path, {
    method: route.method,
    signal,
    cache: "no-store",
    // See request() in ../api.ts for the origin sent by Firefox and Safari.
    mode: "cors",
    redirect: "error",
    headers: {
      ...organizationHeaders(),
      ...(route.method === "GET" ? {} : { "Content-Type": "application/json", ...headers }),
    },
    body: route.method === "GET" ? undefined : JSON.stringify(parsed.data),
  });
  if (!response.ok) {
    if (response.status === 401 && !signal?.aborted) sessionEvents.dispatchEvent(new Event("expired"));
    const failure = ApiErrorSchema.safeParse(await response.json().catch(() => null));
    throw new FailureResponse(response.status, failure.data?.error);
  }
  const output =
    operation === "frame"
      ? frame
      : operation === "promote" || operation === "rollback" || operation === "starter"
        ? activation
        : route.output;
  return output.parse(await response.json()) as Output<K>;
}

export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  // Consumers remount with their resource (route, table or revision).
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    setData(undefined);
    load(signal).then(
      (result) => {
        if (!signal.aborted) setData(result);
      },
      (reason) => {
        if (!signal.aborted) setError(message(reason));
      },
    );
    return () => controller.abort();
  }, [attempt]);
  return { data, error, retry: () => setAttempt((n) => n + 1) };
}
