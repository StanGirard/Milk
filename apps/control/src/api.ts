import { useEffect, useState } from "react";

// "expired" ends the session. "denied" asks the shell to compare its organization
// and rights with the server, because another tab may have changed them.
export const sessionEvents = new EventTarget();

export function reportStatus(status: number, scoped: boolean) {
  if (status === 401) sessionEvents.dispatchEvent(new Event("expired"));
  if (status === 403 && scoped) sessionEvents.dispatchEvent(new Event("denied"));
}

// One document represents one selection. Only the server can switch it.
let expectedOrganization: string | undefined;
export function expectOrganization(id?: string) {
  expectedOrganization = id;
}

export function organizationHeaders(): Record<string, string> {
  return expectedOrganization ? { "X-Milk-Organization": expectedOrganization } : {};
}

// Keep an action pending until the next document replaces this one.
export function leave(navigate: () => void) {
  navigate();
  return new Promise<never>(() => {});
}

export class RequestError extends Error {
  constructor(public status: number, public code?: string) {
    super();
  }
}

export async function request<T = { ok: true }>(
  path: string,
  method = "GET",
  body: object = {},
  signal?: AbortSignal,
  scoped = true,
): Promise<T> {
  const scope = scoped ? organizationHeaders() : {};
  const response = await fetch("/api" + path, {
    method,
    signal,
    cache: "no-store",
    // Firefox and Safari send "Origin: null" in same-origin mode when the page
    // sets no-referrer, and the server only accepts its own origin.
    mode: "cors",
    redirect: "error",
    headers: {
      ...scope,
      ...(path === "/apps" && { "X-Milk-Drafts": "1", "X-Milk-Visibility": "1" }),
      ...(method === "GET" ? {} : { "Content-Type": "application/json" }),
    },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const publicRoute = ["/login", "/join", "/me", "/register", "/auth/google", "/options"].includes(path);
    if (!signal?.aborted && (response.status !== 401 || !publicRoute)) {
      reportStatus(response.status, "X-Milk-Organization" in scope);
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
  if (error instanceof TypeError) return "Connexion interrompue. Vérifiez le réseau et réessayez.";
  if (!(error instanceof RequestError)) return fallback;
  if (error.code === "invalid_current_password") return "Le mot de passe actuel est incorrect. Réessayez.";
  if (error.status === 429) return "Trop de tentatives. Réessayez dans quelques minutes.";
  if (error.status >= 500) return "Service indisponible. Réessayez dans un instant.";
  return fallback;
}

// With keep, a page revisited in this document shows its last answer while it
// reloads. Answers never reach browser storage and are dropped with the session.
const visited = new Map<string, unknown>();
sessionEvents.addEventListener("expired", () => visited.clear());

export function lastSeen<T>(path: string) {
  return visited.get(path) as T | undefined;
}

export function useResource<T>(path: string, { keep = false } = {}) {
  const [data, setData] = useState(() => keep ? lastSeen<T>(path) : undefined);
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
        if (signal.aborted) return;
        visited.delete(path);
        setError(message(error, "Impossible de charger cette page. Vérifiez vos droits d’accès."));
      },
    );
    return () => controller.abort();
  }, [path, attempt]);
  useEffect(() => {
    if (keep && data !== undefined) visited.set(path, data);
  }, [path, data]);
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
