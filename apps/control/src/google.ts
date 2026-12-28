import { request } from "./api.js";
import { appRoute, demoQuery } from "./routes.js";

// Only canonical player routes may leave the portal as a return path.
function destination(path: string) {
  const route = appRoute(path);
  if (route?.panel !== "player") return "/";
  if (!route.previewRevisionId) return "/apps/" + route.slug;
  if (!/^[a-zA-Z0-9_-]+$/.test(route.previewRevisionId)) return "/";
  return `/apps/${route.slug}/preview/${route.previewRevisionId}`;
}

const storageKey = "milk.google.return";
export const googleFailed = location.pathname === "/login" &&
  new URLSearchParams(location.search).get("error") === "google";

// The invitation survives only this tab's trip through Google. Consume it
// before rendering anything, including on a failed callback.
export function resumeGoogle() {
  try {
    const raw = sessionStorage.getItem(storageKey);
    sessionStorage.removeItem(storageKey);
    if (!raw) return;
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== "object" || !("expires" in saved) || typeof saved.expires !== "number" ||
        !Number.isFinite(saved.expires) || saved.expires < Date.now() ||
        !("path" in saved) || typeof saved.path !== "string") return;
    if ("invitation" in saved && typeof saved.invitation === "string" && saved.invitation && (googleFailed || location.pathname === "/join")) {
      history.replaceState(null, "", "/join");
      return saved.invitation;
    }
    const path = destination(saved.path);
    if (path === "/" && "demo" in saved && typeof saved.demo === "string" && (googleFailed || location.pathname === "/")) {
      const selection = demoQuery(saved.demo);
      if (selection) {
        history.replaceState(null, "", (googleFailed ? "/login" : "/") + selection);
        return;
      }
    }
    if (googleFailed || (path.includes("/preview/") && location.pathname === "/")) {
      history.replaceState(null, "", path);
    }
  } catch {
    // Unavailable storage or malformed entry. The original link still works.
  }
}

export async function googleSignIn(invitation?: string) {
  const path = invitation ? "/join" : destination(location.pathname.replace(/\/+$/, ""));
  // Google accepts live slugs only. Restore the preview locally so a
  // preview link can never open production by mistake.
  const returnTo = path.includes("/preview/") ? "/" : path;
  const result = await request<unknown>("/auth/google", "POST", { returnTo, invitation });
  if (!result || typeof result !== "object" || !("url" in result) || typeof result.url !== "string") throw new Error();
  const url = new URL(result.url);
  if (url.origin !== "https://accounts.google.com" || url.protocol !== "https:" || url.username || url.password) {
    throw new Error();
  }
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({
      path, invitation, demo: !invitation && path === "/" ? demoQuery(location.search) : "", expires: Date.now() + 10 * 60_000,
    }));
  } catch {
    if (invitation || path !== returnTo) throw new Error();
  }
  location.assign(url);
}
