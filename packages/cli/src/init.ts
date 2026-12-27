import { mkdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { stringify } from "yaml";
import { SlugSchema } from "../../core/src/index.js";
import { defaultOrigin, originOf } from "./api.js";
import { fail } from "./errors.js";
import { jsonFile, optional, save, protectState } from "./files.js";
import { manifestFrom } from "./project.js";

const starter = (slug: string) => `<!doctype html>
<html lang="fr">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${slug}</title>
<style>
  * { box-sizing: border-box }
  body { margin: 0; min-height: 100svh; display: grid; place-items: center;
    background: radial-gradient(circle at 20% 0%, #e6f2df, transparent 60%), #fff9ef;
    color: #173e32; font: 1.1rem/1.55 system-ui; padding: 1rem }
  main { width: min(100%, 34rem); padding: clamp(1.5rem,6vw,4rem);
    border-radius: 2rem; background: #fffefa; box-shadow: 0 1rem 4rem #183d3112 }
  header { display: flex; align-items: center; gap: .7rem; overflow-wrap: anywhere }
  header::before { content: ""; flex: none; width: 1.5rem; height: 1.5rem;
    border-radius: 100% 0 100% 0; background: #47874d; transform: rotate(-15deg) }
  h1 { font: 500 clamp(2.4rem,8vw,4rem)/1 Georgia,serif; letter-spacing: -.04em }
  summary { cursor: pointer; color: #286338; font-weight: 600; padding: .6rem 0 }
  code { font-size: .95em; background: #edf5e7; padding: .15em; overflow-wrap: anywhere }
</style>
<main>
  <header>${slug}</header>
  <h1>Bienvenue chez vous.</h1>
  <p>Voici votre première page Milk. Que voulez-vous y faire pousser ?</p>
  <details>
    <summary>Personnaliser ma page</summary>
    <p>Modifiez le titre dans <code>web/index.html</code>, puis actualisez la page pour voir votre idée prendre forme.</p>
  </details>
</main>
</html>
`;

function registry(value: string | true, slug: string) {
  const url = (value === true ? defaultOrigin() : originOf(value)) + "/r/{name}.json";
  const file = "components.json";
  const fresh = !optional(file);
  const raw = !fresh ? jsonFile(file) : {
    "$schema": "https://ui.shadcn.com/schema.json",
    style: "new-york", rsc: false, tsx: false,
    tailwind: { config: "", css: "src/index.css", baseColor: "neutral", cssVariables: true },
    aliases: { components: "@/components", utils: "@/lib/utils", ui: "@/components/ui", lib: "@/lib", hooks: "@/hooks" },
  };
  const config = z.looseObject({ registries: z.record(z.string(), z.unknown()).optional() }).parse(raw);
  const entries = config.registries ?? {};
  if (Object.hasOwn(entries, "@milk")) {
    if (entries["@milk"] !== url) fail("REGISTRY_EXISTS", "Resolve the existing @milk registry in components.json.");
    return;
  }
  if (fresh) {
    if (!optional("jsconfig.json") && !optional("tsconfig.json")) {
      save("jsconfig.json", JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@/*": ["./src/*"] } },
      }, null, 2) + "\n");
    }
    if (!optional("package.json")) {
      save("package.json", JSON.stringify({ name: slug, private: true }, null, 2) + "\n");
    }
    if (!optional("src/index.css")) save("src/index.css", "/* Local styles */\n");
  }
  config.registries = { ...entries, "@milk": url };
  save(file, JSON.stringify(config, null, 2) + "\n", true);
}

type InitOptions = { here?: boolean; frontend?: string; design?: boolean; registry?: string | true };

export function init(name?: string, options: InitOptions = {}) {
  if (!name || options.here) return { ...initialize(name, options), directory: "." };
  if (!SlugSchema.safeParse(name).success) fail("INVALID_SLUG", "Expected a lowercase app slug.");
  const parent = process.cwd();
  if (optional(name)) fail("EXISTS", "Destination exists. Enter the project and use milk init --here.");
  mkdirSync(name, { mode: 0o700 });
  try {
    process.chdir(name);
    return { ...initialize(name, options), directory: name };
  } catch (error) {
    process.chdir(parent);
    rmSync(join(parent, name), { recursive: true, force: true });
    throw error;
  } finally {
    process.chdir(parent);
  }
}

function initialize(name: string | undefined, options: InitOptions) {
  const existing = optional("milk.yaml") ? manifestFrom() : undefined;
  const fallback = basename(process.cwd()).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const slug = SlugSchema.safeParse(name ?? existing?.app ?? fallback);
  if (!slug.success) fail("INVALID_SLUG", "Specify a lowercase app slug, e.g. milk init mon-app.");
  if (existing && existing.app !== slug.data) fail("EXISTS", "milk.yaml already defines another app.");
  const frontend = options.frontend ?? existing?.frontend ?? "web";
  if (existing && existing.frontend !== frontend) fail("EXISTS", "Edit the existing frontend in milk.yaml.");
  const manifest = { app: slug.data, frontend };
  manifestFrom(Buffer.from(stringify(manifest)));
  if (options.registry) registry(options.registry, slug.data);
  const design = options.design || optional("DESIGN.md") ? "DESIGN.md" : undefined;
  if (!existing) {
    if (frontend.replace(/\/$/, "") === "web" && !optional("web/index.html")) save("web/index.html", starter(slug.data));
    save("milk.yaml", stringify({ ...manifest, design }));
  }
  if (options.design && !optional("DESIGN.md")) {
    save("DESIGN.md", "# Direction visuelle\n\nFond ivoire, encre vert sapin, titres en sérif. Garder une lecture confortable sur mobile et un focus clavier visible.\n");
  }
  if (!optional("AGENTS.md")) {
    save("AGENTS.md", `# Editing this Milk app

Read milk.yaml and the design notes first. Keep the French interface responsive and accessible.
The player blocks form submission before onSubmit runs. Use labelled fields and a native button
with type="button". Bind onClick={save} in React or button.addEventListener("click", save) in JavaScript.
For native validation, save only if form.reportValidity() returns true. Test Tab then Enter or Space
on the button. Handle keyboard shortcuts in the app and keep Enter for new lines in textareas.
Build locally. Use relative assets and load /sdk.js before the app module for data access.
Run milk types after changing tables or connection permissions. Handle loading, empty and error states.
Never put credentials in source, assets or seeds. Inspect milk deploy --dry-run --json before upload.
Review dependencies and scripts before running them. For updates use milk deploy --preview --json
and share the private preview for owner review. Keep .milk/ local and out of Git.
`);
  }
  protectState(".");
  return { slug: slug.data, frontend };
}
