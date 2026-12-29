import { useEffect, useLayoutEffect, useState } from "react";
import { appRoute } from "./routes.js";

export const currentPath = () => location.pathname.replace(/\/+$/, "") || "/";

// Pages under the shared header change without reloading the document. Apps,
// sign-in and organization changes always start from a fresh one.
function shared(path: string) {
  return ["/", "/tokens", "/connections", "/variables", "/members"].includes(path) || appRoute(path)?.panel === "studio";
}

export function navigate(target: string) {
  const url = new URL(target, location.origin);
  if (url.origin !== location.origin) return;
  if (!shared(url.pathname) || !shared(currentPath()) || url.pathname === currentPath()) return location.assign(url);
  rememberScroll();
  history.pushState(null, "", url);
  window.dispatchEvent(new Event("milk:navigate"));
}

function rememberScroll() {
  history.replaceState({ ...history.state, scroll: scrollY }, "");
}

export function usePath() {
  const [path, setPath] = useState(currentPath);
  const [moves, setMoves] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    function show() {
      const next = currentPath();
      if (!shared(next)) return location.reload();
      setPath(next);
      setMoves((n) => n + 1);
    }
    window.addEventListener("milk:navigate", show, { signal });
    if (shared(currentPath())) {
      window.addEventListener("popstate", show, { signal });
      window.addEventListener("pagehide", rememberScroll, { signal });
      document.addEventListener("click", (event) => {
        const link = event.target instanceof Element && event.target.closest("a");
        if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey ||
            event.shiftKey || event.altKey || link.target || link.hash || link.origin !== location.origin) return;
        const next = link.pathname.replace(/\/+$/, "") || "/";
        // Following the current page's own link still reloads it.
        if (!shared(next) || next === currentPath()) return;
        event.preventDefault();
        navigate(link.href);
      }, { signal });
    }
    return () => abort.abort();
  }, []);
  useLayoutEffect(() => {
    if (!moves) return;
    if (!document.querySelector("dialog[open]")) document.getElementById("content")?.focus({ preventScroll: true });
    if (typeof history.state?.scroll !== "number") scrollTo(0, 0);
  }, [path]);
  return path;
}

// The list arrives after the browser has tried to restore its scroll position.
export function useScrollRestoration(ready: boolean) {
  useLayoutEffect(() => {
    const top: unknown = history.state?.scroll;
    if (ready && typeof top === "number") scrollTo(0, top);
  }, [ready]);
}
