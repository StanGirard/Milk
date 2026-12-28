import { posthog } from "posthog-js";

const POSTHOG_HOST = "https://us.i.posthog.com";

let initialized = false;

function sanitizedUrl() {
  return location.origin + location.pathname + location.search;
}

export function initAnalytics() {
  const key = import.meta.env.VITE_POSTHOG_KEY?.trim();
  if (!key || initialized) return;
  posthog.init(key, {
    api_host: POSTHOG_HOST,
    capture_pageview: false,
    capture_pageleave: true,
    disable_external_dependency_loading: true,
  });
  initialized = true;
  const capturePageview = () => {
    posthog.capture("$pageview", { $current_url: sanitizedUrl() });
  };
  capturePageview();
  window.addEventListener("milk:navigate", capturePageview);
  window.addEventListener("popstate", capturePageview);
}
