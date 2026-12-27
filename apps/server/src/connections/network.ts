import { Resolver } from "node:dns/promises";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Client } from "undici";
import { fail } from "./errors.js";

const reserved = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3], ["168.63.129.16", 32],
] as const) reserved.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as const) reserved.addSubnet(address, prefix, "ipv6");

export function publicAddress(address: string) {
  if (isIP(address) === 4) return !reserved.check(address, "ipv4");
  return isIP(address) === 6 && /^[23][0-9a-f]{3}:/i.test(address) && !address.includes("%") &&
    !reserved.check(address, "ipv6");
}

export function endpoint(value: string) {
  const url = URL.parse(value);
  if (!url || value.length > 2048 || url.protocol !== "https:" || url.username ||
      url.password || /[?#\\\s]/.test(value)) fail("UNSAFE_ENDPOINT");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (isIP(host) ? !publicAddress(host) :
    !host.includes(".") || /\.(localhost|local|internal|localdomain|home\.arpa)$/.test(host)) {
    fail("UNSAFE_ENDPOINT");
  }
  return url;
}

// Check on every socket lookup and give TLS exactly the checked addresses.
// Literal addresses bypass lookup and are checked in endpoint(). dns.lookup
// would share a few process-wide threads: names whose DNS server never answers
// would delay every other lookup, including the database's.
export function publicLookup(resolver: Pick<Resolver, "resolve4" | "resolve6">): LookupFunction {
  return async (host, options, callback) => {
    const [v4, v6] = await Promise.all([
      resolver.resolve4(host).catch(() => []), resolver.resolve6(host).catch(() => []),
    ]);
    const addresses = [
      ...v4.map(address => ({ address, family: 4 })), ...v6.map(address => ({ address, family: 6 })),
    ];
    if (!addresses.length || addresses.some(a => !publicAddress(a.address))) {
      callback(new Error("Endpoint unavailable"), "", 0);
    } else if (options.all) {
      callback(null, addresses);
    } else {
      callback(null, addresses[0].address, addresses[0].family);
    }
  };
}

export function openClient(url: URL) {
  const lookup = publicLookup(new Resolver({ timeout: 1500, tries: 2 }));
  return new Client(url.origin, {
    connect: { lookup, rejectUnauthorized: true, timeout: 5000 },
    maxHeaderSize: 16384,
  });
}
