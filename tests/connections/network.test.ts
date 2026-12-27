import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { Resolver } from "node:dns/promises";
import { once } from "node:events";
import { test } from "node:test";
import { publicLookup } from "../../apps/server/src/connections/network.js";

const zone: Record<string, { A?: string; AAAA?: string }> = {
  "both.example.com": { A: "1.1.1.1", AAAA: "2606:4700:4700::1111" },
  "v4.example.com": { A: "1.1.1.1" },
  "rebound.example.com": { A: "10.0.0.2" },
  "mixed.example.com": { A: "1.1.1.1", AAAA: "fd00::1" },
};

test("endpoint names resolve through their own resolver and only to public addresses", async t => {
  const server = createSocket("udp4");
  server.on("message", (query, peer) => {
    let end = 12;
    const labels: string[] = [];
    while (query[end]) {
      labels.push(query.toString("latin1", end + 1, end + 1 + query[end]));
      end += query[end] + 1;
    }
    const name = labels.join(".");
    if (name.startsWith("silent")) return;
    const type = query.readUInt16BE(end + 1);
    const address = zone[name]?.[type === 1 ? "A" : "AAAA"];
    const reply = Buffer.concat([query.subarray(0, end + 5), ...address ? [
      Buffer.from([0xc0, 12, 0, type, 0, 1, 0, 0, 0, 60, 0, type === 1 ? 4 : 16]),
      type === 1 ? Buffer.from(address.split(".").map(Number)) : ipv6(address),
    ] : []]);
    reply.writeUInt16BE(0x8180, 2);
    reply.writeUInt16BE(address ? 1 : 0, 6);
    reply.writeUInt32BE(0, 8);
    server.send(reply, peer.port, peer.address);
  });
  server.bind(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const resolver = new Resolver({ timeout: 100, tries: 1 });
  resolver.setServers(["127.0.0.1:" + server.address().port]);
  const lookup = publicLookup(resolver);
  const resolve = (host: string, all = true) => new Promise((done, failed) =>
    lookup(host, { all }, (error, address) => error ? failed(error) : done(address)));

  const v4 = { address: "1.1.1.1", family: 4 };
  assert.deepEqual(await resolve("both.example.com"), [v4, { address: "2606:4700:4700::1111", family: 6 }]);
  assert.deepEqual(await resolve("v4.example.com."), [v4]);
  assert.equal(await resolve("v4.example.com", false), "1.1.1.1");
  for (const host of ["rebound", "mixed", "missing", "silent"]) {
    await assert.rejects(resolve(host + ".example.com"), /Endpoint unavailable/, host);
  }
});

function ipv6(address: string) {
  const [head, tail] = address.split("::").map(part => part.split(":"));
  const groups = [...head, ...Array<string>(8 - head.length - tail.length).fill("0"), ...tail];
  return Buffer.from(groups.map(group => group.padStart(4, "0")).join(""), "hex");
}
