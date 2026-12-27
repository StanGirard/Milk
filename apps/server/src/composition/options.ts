import { z } from "zod";
import { hostname } from "../domains/dns.js";

export function settings(env: NodeJS.ProcessEnv, publicOrigin: string) {
  const previous = URL.parse(env.MILK_PREVIOUS_ORIGIN ?? "");
  const previousHost = previous?.protocol === "https:" && previous.origin === env.MILK_PREVIOUS_ORIGIN &&
    previous.origin !== publicOrigin && publicOrigin.startsWith("https://") ? previous.host : undefined;
  const target = env.MILK_DOMAINS_ENABLED === "true" ? hostname(env.MILK_DOMAIN_TARGET) : undefined;
  const options = {
    signup: env.MILK_SIGNUP_ENABLED === "true",
    google: Boolean(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim()),
    email: Boolean(env.RESEND_API_KEY?.trim()) && z.email().safeParse(env.MILK_EMAIL_FROM?.trim()).success,
    domains: Boolean(target),
  };
  return { options, previousHost, target };
}
