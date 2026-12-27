import { Resolver } from "node:dns/promises";

export type DomainResolver = Pick<Resolver, "resolveTxt" | "resolveCname">;

export function hostname(value: string | undefined, subdomain = false) {
  // Reserve space for the _milk TXT label. Accept ASCII / IDNA A-labels only.
  if (!value || value.length > (subdomain ? 247 : 253) || /[^a-zA-Z0-9.-]/.test(value)) return;
  const host = value.toLowerCase();
  const labels = host.split(".");
  if (labels.length < (subdomain ? 3 : 2) ||
      labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      !/^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(labels.at(-1)!) ||
      /\.(?:localhost|local|localdomain|internal|home|lan|corp|onion|arpa|invalid|test|example)$/.test(host) ||
      URL.parse("https://" + host)?.hostname !== host) return;
  return host;
}

export function dnsResolver() {
  return new Resolver({ timeout: 2500, tries: 2 });
}

export async function proves(resolver: DomainResolver, host: string, challenge: string, target: string) {
  try {
    const [txt, cname] = await Promise.all([
      resolver.resolveTxt("_milk." + host),
      resolver.resolveCname(host),
    ]);
    return txt.some(parts => parts.join("") === challenge) &&
      cname.length === 1 && cname[0].toLowerCase().replace(/\.$/, "") === target;
  } catch {
    return false;
  }
}
