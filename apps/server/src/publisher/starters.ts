import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { FilesSchema, ManifestSchema, routes } from "../../../../packages/core/src/index.js";
import { validateArchive } from "./archive.js";
import { fail } from "./errors.js";

// Instantiate only the bundled, editable source. The normal publisher still
// validates both trees, creates isolated storage and records the first version.
export async function starter(input: unknown) {
  const parsed = routes.starter.input.safeParse(input);
  if (!parsed.success) fail(400, "INVALID_INPUT", "Choose a starter and a valid app address");
  const { template, slug } = parsed.data;
  const file = await readFile("dist/starters/" + template + ".json", "utf8")
    .catch(() => fail(503, "STARTER_UNAVAILABLE", "Starter unavailable"));
  const source = FilesSchema.parse(JSON.parse(file));
  const original = Buffer.from(source["milk.yaml"], "base64").toString("utf8");
  const yaml = original.replace(/^app: [a-z-]+$/m, "app: " + JSON.stringify(slug));
  const manifest = ManifestSchema.parse(parse(yaml));
  if (manifest.app !== slug || manifest.frontend !== "web") {
    fail(503, "STARTER_UNAVAILABLE", "Unexpected starter manifest");
  }
  source["milk.yaml"] = Buffer.from(yaml).toString("base64");
  const assets = Object.fromEntries(Object.entries(source)
    .filter(([name]) => name.startsWith("web/"))
    .map(([name, value]) => [name.slice(4), value]));
  return validateArchive({ manifest, source, assets });
}
