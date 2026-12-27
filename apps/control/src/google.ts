import { z } from "zod";
import { request } from "./api.js";
import { appRoute } from "./routes.js";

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
    const saved = z.object({
      expires: z.number(), path: z.string(), invitation: z.string().optional(),
    }).parse(JSON.parse(raw));
    if (saved.expires < Date.now()) return;
    if (saved.invitation && (googleFailed || location.pathname === "/join" || location.pathname === "/")) {
      history.replaceState(null, "", "/join");
      return saved.invitation;
    }
    if (googleFailed) history.replaceState(null, "", destination(saved.path));
  } catch {
    // Unavailable storage or malformed entry. The original link still works.
  }
}

export async function googleSignIn(invitation?: string) {
  const returnTo = invitation ? "/join" : destination(location.pathname.replace(/\/+$/, ""));
  const result = await request<unknown>("/auth/google", "POST", { returnTo });
  const url = new URL(z.object({ url: z.string() }).parse(result).url);
  if (url.origin !== "https://accounts.google.com" || url.username || url.password) throw new Error();
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({
      path: returnTo, invitation, expires: Date.now() + 10 * 60_000,
    }));
  } catch {
    if (invitation) throw new Error();
  }
  location.assign(url);
}
