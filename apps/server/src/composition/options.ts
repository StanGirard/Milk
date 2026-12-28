import { z } from "zod";
import { hostname } from "../domains/dns.js";
import { delivery } from "../identity/delivery.js";

export function settings(env: NodeJS.ProcessEnv, publicOrigin: string) {
  const previous = URL.parse(env.MILK_PREVIOUS_ORIGIN ?? "");
  const previousHost = previous?.protocol === "https:" && previous.origin === env.MILK_PREVIOUS_ORIGIN &&
    previous.origin !== publicOrigin && publicOrigin.startsWith("https://") ? previous.host : undefined;
  const target = env.MILK_DOMAINS_ENABLED === "true" ? hostname(env.MILK_DOMAIN_TARGET) : undefined;
  const suffix = env.MILK_DOMAINS_ENABLED === "true" ? hostname(env.MILK_APP_DOMAIN) : undefined;
  const appDomain = suffix && suffix.length <= 189 && publicOrigin.startsWith("https:") ? suffix : undefined;
  const targets = new Map<string, string>();
  if (target && env.MILK_DOMAIN_TARGETS?.trim()) {
    let overrides: Record<string, string>;
    try {
      overrides = z.record(z.string(), z.string()).parse(JSON.parse(env.MILK_DOMAIN_TARGETS));
    } catch {
      throw new Error("Invalid MILK_DOMAIN_TARGETS");
    }
    for (const [alias, cname] of Object.entries(overrides)) {
      const root = alias.startsWith("*.") && hostname(alias.slice(2));
      const domain = root ? "*." + root : hostname(alias, true);
      const destination = hostname(cname);
      if (!domain || !destination || targets.has(domain)) throw new Error("Invalid MILK_DOMAIN_TARGETS");
      targets.set(domain, destination);
    }
  }
  const options = {
    signup: env.MILK_SIGNUP_ENABLED === "true",
    google: Boolean(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim()),
    email: Boolean(delivery(env)),
    domains: Boolean(target || appDomain),
  };
  return { options, previousHost, target, targets, appDomain };
}
