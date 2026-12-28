import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { contributes, inventory } from "./licenses.mjs";

// Resolve legal files from the checkout even when packaging a staged CLI.
const root = fileURLToPath(new URL("../", import.meta.url));
const json = path => JSON.parse(readFileSync(join(root, path), "utf8"));
const lock = json("package-lock.json");

// Review changed terms before shipping them. In particular, lucide-react's
// ISC metadata alone doesn't cover the Feather MIT notice in its LICENSE.
const react = "da6d3703ed11cbe42bd212c725957c98da23cbff1998c05fa4b3d976d1a58e93";
const reviewed = new Map([
  ["croner", "4538e879f3133b545cf58410f3f0ef6f0ecc359aac33351883c9670f68ac9abe"],
  ["acorn", "76a876cf886ff9be2a8b5e2e86514fed06223c8c9f0c1e9ee9606e93841e00b7"],
  ["acorn-walk", "c2d8184ea9becd063aa40be243e8c6ec2c4f72828fdfe4b0752664ef73e96ed3"],
  ["htmlparser2", "204cfa747341660e4da64cd23e8c876c6b20279d247f48564993d3fc4a2eab47"],
  ["entities", "cb992345949ccd6e8394b2cd6c465f7b897c864f845937dbf64e8997f389e164"],
  ["@fontsource-variable/dm-sans", "2af94f4fb533be8fa23282eb33e08ca311ddf47c2f32777e2040b282deeec65c"],
  ["@fontsource-variable/bricolage-grotesque", "4b5a7d8f37f5602621c8a8d7358a6a2e71317e6c231c661e15aef0275d3e07ba"],
  ["Milk", "f962c016d902821dba1ef82df0db0b94168ae65b042b23235de029268a6b6eb9"],
  ["commander", "04512a63dce4d2d506ad612dc0bd7681ccf6e3655f7b6eaef7dfac8323d1ec0b"],
  ["lucide-react", "b495047bd93a9b06913511076f504daba17d5bbeb3e0650f3bb53a4220329c57"],
  ["react", react], ["react-dom", react], ["scheduler", react],
  ["three", "8b378ebe60e2fe500158cb0ac71cb5e8b7d92953c2abcc63a0eb90499653b5bc"],
  ["tar", "8a1af140fdfbf5afd3df27f7e662f989c5b963a300020dfafce42033cae9e004"],
  ["yaml", "5bba27375d93e9119f76c1015f7672cf9ad5f70952296e0842fb2243d6376869"],
  ["zod", "3f1189b28e3866e0d979968d466b78f813f76827cfdca1fbb124cc0a5c8841f8"],
]);

function license(name, path) {
  const text = readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n");
  if (createHash("sha256").update(text).digest("hex") !== reviewed.get(name)) {
    throw Error("Missing or unreviewed license for " + name);
  }
  return text.trimEnd();
}

const milk = license("Milk", "LICENSE");

export function notices(ids = [], target = "cli") {
  const shipped = new Map();
  for (const id of ids) {
    const file = relative(root, resolve(id.replace(/^\0/, ""))).replaceAll("\\", "/");
    const path = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)?.[1];
    if (path) shipped.set(path, new Set([target]));
  }
  if (target === "sdk" && shipped.size) throw Error("SDK must remain dependency-free");

  const groups = new Map([[milk, ["Milk"]]]);
  for (const row of inventory(lock, shipped)) {
    if (!row.bundledIn.length) continue;
    const { path, name, version, missingLicense } = row;
    const pkg = json(path + "/package.json");
    if (missingLicense || pkg.name !== name || pkg.version !== version || pkg.license !== row.license) {
      throw Error("Inconsistent package or license metadata for " + name);
    }
    const text = license(name, path + (name === "tar" ? "/LICENSE.md" : "/LICENSE"));
    if (!groups.has(text)) groups.set(text, []);
    groups.get(text).push(name + "@" + version);
  }
  const sections = [...groups].map(([text, names]) => names.join(", ") + "\n" + text);
  return "/*\n" + sections.join("\n\n") + "\n*/\n";
}

export function esbuildNotices(metafile, target) {
  const [output] = Object.values(metafile.outputs);
  const ids = Object.keys(output.inputs).filter(id =>
    id !== output.entryPoint && output.inputs[id].bytesInOutput);
  return notices(ids, target);
}

// Run after minification but before Rollup hashes each chunk.
export const portalNotices = {
  name: "milk-notices",
  renderChunk: {
    order: "post",
    handler(code, { modules }) {
      const ids = Object.keys(modules).filter(id => contributes(id, modules[id]));
      return code + "\n" + notices(ids, "portal");
    },
  },
};
