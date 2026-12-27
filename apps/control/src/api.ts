import { useEffect, useState } from "react";

export const sessionEvents = new EventTarget();

class RequestError extends Error {
  constructor(public status: number, public code?: string) {
    super();
  }
}

export async function request<T = { ok: true }>(
  path: string,
  method = "GET",
  body: object = {},
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch("/api" + path, {
    method,
    signal,
    cache: "no-store",
    mode: "same-origin",
    redirect: "error",
    ...(method === "GET"
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  if (!response.ok) {
    if (response.status === 401 && !["/login", "/join", "/me"].includes(path)) {
      sessionEvents.dispatchEvent(new Event("expired"));
    }
    if (path === "/password" && response.status === 400) {
      const failure = await response.json().catch(() => null);
      throw new RequestError(response.status, failure?.error?.code);
    }
    throw new RequestError(response.status);
  }
  return response.json();
}

function message(error: unknown, fallback: string) {
  if (!(error instanceof RequestError)) return "Connexion interrompue. Vérifiez le réseau et réessayez.";
  if (error.code === "invalid_current_password") return "Le mot de passe actuel est incorrect. Réessayez.";
  if (error.status === 429) return "Trop de tentatives. Réessayez dans quelques minutes.";
  if (error.status >= 500) return "Service indisponible. Réessayez dans un instant.";
  return fallback;
}

export function useResource<T>(path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    request<T>(path, "GET", {}, signal).then(
      (result) => {
        if (!signal.aborted) setData(result);
      },
      (error) => {
        if (!signal.aborted)
          setError(message(error, "Impossible de charger cette page. Vérifiez vos droits d’accès."));
      },
    );
    return () => controller.abort();
  }, [path, attempt]);
  return { data, setData, error, retry: () => setAttempt((n) => n + 1) };
}

export function useAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>, fallback: string) {
    if (pending) return;
    setError("");
    setPending(true);
    try {
      await action();
    } catch (error) {
      setError(message(error, fallback));
    } finally {
      setPending(false);
    }
  }
  return { pending, error, run, clearError: () => setError("") };
}
