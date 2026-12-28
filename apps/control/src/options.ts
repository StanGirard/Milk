import { useEffect, useState } from "react";
import type { PortalOptions } from "../../../packages/core/src/organizations.js";
import { request } from "./api.js";

// The public home page needs only the installation flags. Keep the validation
// of the full authenticated API in its own lazy bundle.
function flags(value: unknown): value is PortalOptions {
  if (!value || typeof value !== "object") return false;
  const keys: Record<keyof PortalOptions, true> = { signup: true, google: true, email: true, domains: true };
  return Object.keys(keys).every(key => typeof Reflect.get(value, key) === "boolean");
}

// The installation's options are the same for every panel in this document.
// Undefined while loading, null when the server cannot provide them.
let known: PortalOptions | null | undefined;
let loading: Promise<void> | undefined;

export function loadOptions() {
  return loading ??= request<unknown>("/options").then(
    (result) => { known = flags(result) ? result : null; },
    () => { loading = undefined; },
  );
}

export function useOptions() {
  const [options, setOptions] = useState(known);
  useEffect(() => {
    if (options) return;
    let mounted = true;
    void loadOptions().then(() => { if (mounted) setOptions(known ?? null); });
    return () => { mounted = false; };
  }, []);
  return options;
}
