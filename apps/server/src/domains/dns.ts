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

async function txtRecord(resolver: DomainResolver, name: string, challenge: string) {
  const values = await resolver.resolveTxt(name);
  return values.some(parts => parts.join("") === challenge);
}

async function cnameRecord(resolver: DomainResolver, name: string, target: string) {
  const cname = await resolver.resolveCname(name);
  return cname.length === 1 && cname[0].toLowerCase().replace(/\.$/, "") === target;
}

export async function zoneProof(resolver: DomainResolver, zone: string, host: string, challenge: string, target: string) {
  const [txt, wildcard] = await Promise.all([
    txtRecord(resolver, "_milk-zone." + zone, challenge).catch(() => false),
    cnameRecord(resolver, host, target).catch(() => false),
  ]);
  return { txt, wildcard, verified: txt && wildcard };
}

export async function proves(resolver: DomainResolver, host: string, challenge: string, target: string) {
  try {
    const [txt, cname] = await Promise.all([
      txtRecord(resolver, "_milk." + host, challenge),
      cnameRecord(resolver, host, target),
    ]);
    return txt && cname;
  } catch {
    return false;
  }
}
