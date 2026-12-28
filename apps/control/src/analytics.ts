import { posthog } from "posthog-js";
import { currentPath } from "./navigation.js";

// Pageviews only. The portal shows names, emails and one-time tokens, so no
// autocapture, recording or URL fragments. The content policy allows this host alone.
export function initAnalytics() {
  const key = import.meta.env.VITE_POSTHOG_KEY?.trim();
  if (!key) return;
  posthog.init(key, {
    api_host: "https://us.i.posthog.com",
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: true,
    capture_performance: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_capture_url_hashes: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
  });
  let last: string | undefined;
  const capturePageview = () => {
    // Fragment changes also fire popstate without changing the page.
    const path = currentPath();
    if (path === last) return;
    last = path;
    posthog.capture("$pageview", { $current_url: location.origin + location.pathname + location.search });
  };
  capturePageview();
  window.addEventListener("milk:navigate", capturePageview);
  window.addEventListener("popstate", capturePageview);
}
