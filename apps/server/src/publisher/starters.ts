import { readFile } from "node:fs/promises";
import { parseDocument } from "yaml";
import { FilesSchema, ManifestSchema, routes } from "../../../../packages/core/src/index.js";
import { validateArchive } from "./archive.js";
import { fail } from "./errors.js";

export function starterManifest(original: string, slug: string) {
  const document = parseDocument(original);
  if (document.errors.length || typeof document.get("app") !== "string") {
    fail(503, "STARTER_UNAVAILABLE", "Invalid starter manifest");
  }
  document.set("app", slug);
  const manifest = ManifestSchema.parse(document.toJS());
  if (manifest.app !== slug || manifest.frontend !== "web") {
    fail(503, "STARTER_UNAVAILABLE", "Unexpected starter manifest");
  }
  return { manifest, yaml: document.toString() };
}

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
  const { manifest, yaml } = starterManifest(original, slug);
  source["milk.yaml"] = Buffer.from(yaml).toString("base64");
  const assets = Object.fromEntries(Object.entries(source)
    .filter(([name]) => name.startsWith("web/"))
    .map(([name, value]) => [name.slice(4), value]));
  return validateArchive({ manifest, source, assets, ...(parsed.data.mode && { mode: parsed.data.mode }) });
}
