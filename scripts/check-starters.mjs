// Validate the exact allowlisted files being shipped, using the same loader
// and checks as the publisher. A source tree can run fine while its bundle
// is missing a dependency.
import { starter } from "../apps/server/src/publisher/starters.js";
import { analyze } from "../packages/core/src/analyze.js";
import { starterFiles } from "./starters.mjs";

for (const file of starterFiles) {
  const template = file.slice(0, -".json".length);
  const archive = await starter({ template, slug: "demo-" + template });
  const findings = analyze(archive.input, archive.db?.schema);
  if (findings.length) {
    throw new Error("Invalid starter " + template + "\n" + findings.map(
      d => d.file + ":" + d.line + " " + d.code + " " + d.message,
    ).join("\n"));
  }
}
