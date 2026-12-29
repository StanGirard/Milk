import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { stringify } from "yaml";
import { SlugSchema } from "../../core/src/index.js";
import { modelPaths } from "../../core/src/schema-module.js";
import { defaultOrigin, originOf } from "./api.js";
import { fail } from "./errors.js";
import { jsonFile, optional, save, protectState } from "./files.js";
import { design as designNotes, guide, starter } from "./guide.js";
import { manifestFrom, types } from "./project.js";
import { viteStarter } from "./vite.js";

const read = (file: string) => optional(file) ? readFileSync(file, "utf8") : "";

// Choose the directory to publish only when the project leaves no doubt.
// Otherwise a starter page would be published in place of the real app.
function publishedDirectory() {
  if (optional("web/index.html")) return "web";
  let scripts: Record<string, unknown> | undefined;
  try {
    scripts = (JSON.parse(read("package.json")) as { scripts?: Record<string, unknown> }).scripts;
  } catch { /* A missing or unusual package.json does not describe a build. */ }
  const vite = readdirSync(".").some(name => /^vite\.config\.[cm]?[jt]s$/.test(name));
  if (vite || /\bvite build\b/.test(String(scripts?.build))) return "dist";
  if (typeof scripts?.build === "string") {
    fail("FRONTEND_REQUIRED", "This project has a build step. Name the directory it writes index.html to: milk init --frontend dist");
  }
  const site = ["public", "site", "www", "static", "dist", "build", "out"].find(name => optional(name + "/index.html"));
  if (site) fail("FRONTEND_REQUIRED", "Found " + site + "/index.html. To publish that directory, run milk init --frontend " + site);
  if (optional("index.html")) {
    fail("FRONTEND_REQUIRED", "This directory is a static site, and Milk publishes a subdirectory so that private project files stay out. " +
      "Create web/, move index.html and the files it loads into it, then run milk init again.");
  }
  return "web";
}

function registry(value: string | true, slug: string) {
  const url = (value === true ? defaultOrigin() : originOf(value)) + "/r/{name}.json";
  const file = "components.json";
  const fresh = !optional(file);
  const raw = !fresh ? jsonFile(file) : {
    "$schema": "https://ui.shadcn.com/schema.json",
    style: "new-york", rsc: false, tsx: optional("tsconfig.json"),
    tailwind: { config: "", css: "src/index.css", baseColor: "neutral", cssVariables: true },
    aliases: { components: "@/components", utils: "@/lib/utils", ui: "@/components/ui", lib: "@/lib", hooks: "@/hooks" },
  };
  const config = z.looseObject({ registries: z.record(z.string(), z.unknown()).optional() }).parse(raw);
  const entries = config.registries ?? {};
  if (Object.hasOwn(entries, "@milk")) {
    if (entries["@milk"] !== url) fail("REGISTRY_EXISTS", "components.json already sets @milk to another address. Remove that entry to use " + url + ".");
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

type InitOptions = { here?: boolean; frontend?: string; design?: boolean; registry?: string | true; vite?: boolean; origin?: string };

export function init(name?: string, options: InitOptions = {}) {
  if (!name || options.here) return { ...initialize(name, options), directory: "." };
  if (!SlugSchema.safeParse(name).success) fail("INVALID_SLUG", slugHelp(name));
  const parent = process.cwd();
  if (optional(name)) fail("EXISTS", "./" + name + " already exists. To turn it into a Milk app, run cd " + name + " && milk init. Otherwise choose another slug.");
  mkdirSync(name, { mode: 0o700 });
  try {
    process.chdir(name);
    const result = initialize(name, options);
    return { ...result, directory: name, next: ["cd " + name, ...result.next] };
  } catch (error) {
    process.chdir(parent);
    rmSync(join(parent, name), { recursive: true, force: true });
    throw error;
  } finally {
    process.chdir(parent);
  }
}

// Turn a directory or product name such as "Équipe produit" into a slug.
const slugify = (name: string) => name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-$/g, "");
function slugHelp(name: string) {
  const suggestion = slugify(name);
  return JSON.stringify(name) + " cannot be an app address. Use lowercase letters, digits and single hyphens, starting with a letter" +
    (SlugSchema.safeParse(suggestion).success ? ", such as " + suggestion : ", such as mon-app") + ".";
}

function initialize(name: string | undefined, options: InitOptions) {
  const existing = optional("milk.yaml") ? manifestFrom() : undefined;
  if (!existing && !name && !options.here) {
    let parent = dirname(process.cwd());
    while (parent !== dirname(parent) && !existsSync(join(parent, "milk.yaml"))) parent = dirname(parent);
    if (existsSync(join(parent, "milk.yaml"))) {
      fail("NESTED_PROJECT", "This directory is inside the Milk project " + JSON.stringify(parent) +
        ". Run commands from there. To create a separate app here anyway, use milk init --here.");
    }
  }
  const fallback = slugify(basename(process.cwd()));
  const slug = SlugSchema.safeParse(name ?? existing?.app ?? fallback);
  if (!slug.success) fail("INVALID_SLUG", slugHelp(name ?? basename(process.cwd())));
  if (existing && existing.app !== slug.data) fail("EXISTS", "milk.yaml already defines the app " + existing.app + ". Edit app there, or run milk init " + slug.data + " in another directory.");
  if (options.origin && !options.vite) fail("USAGE", "--origin is for the --vite package download.");
  if (options.vite) {
    if (options.frontend && options.frontend !== "dist") fail("USAGE", "The Vite starter builds into dist.");
    const url = options.origin ?? (typeof options.registry === "string" ? options.registry : undefined);
    const origin = url ? originOf(url) : defaultOrigin();
    if (options.registry === true) options.registry = origin;
    viteStarter(slug.data, origin);
  }
  const frontend = options.frontend ?? existing?.frontend ?? publishedDirectory();
  if (existing && existing.frontend !== frontend) fail("EXISTS", "milk.yaml already publishes " + existing.frontend + ". Edit frontend there.");
  const notes: string[] = [];
  const found = existing ? [] : modelPaths.filter(path => optional(path));
  if (found.length > 1) fail("AMBIGUOUS_SCHEMA", "Choose one model in milk.yaml under services.database.schema.");
  const manifest = { app: slug.data, frontend,
    ...(found.length && { services: { database: { schema: found[0], ...(optional("milk/seed.json") && { seed: "milk/seed.json" }) } } }),
  };
  manifestFrom(Buffer.from(stringify(manifest)));
  if (options.registry) registry(options.registry, slug.data);
  const design = options.design || optional("DESIGN.md") ? "DESIGN.md" : undefined;
  if (!existing) {
    if (frontend.replace(/\/$/, "") === "web" && !optional("web/index.html")) save("web/index.html", starter(slug.data));
    save("milk.yaml", stringify({ ...manifest, design }));
  }
  if (options.design && !optional("DESIGN.md")) {
    save("DESIGN.md", designNotes);
  }
  if (!optional("AGENTS.md")) save("AGENTS.md", guide);
  else if (!read("AGENTS.md").includes("milk")) notes.push("AGENTS.md was kept. Run milk guide to read Milk's own notes, and mention that command in the file.");
  const vite = readdirSync(".").find(file => /^vite\.config\.[cm]?[jt]s$/.test(file));
  if (vite && !/\bbase\s*:|@milk\/vite/.test(read(vite))) notes.push("Add base: \"./\" to " + vite + ". Without it the published page stays blank.");
  if (options.vite) types();
  const typed = readdirSync(".").filter(file => /^tsconfig(?:\.[\w-]+)?\.json$/.test(file));
  if (options.registry && typed.length && !typed.some(file => /"allowJs"\s*:\s*true/.test(read(file)))) {
    notes.push("The @milk blocks are typed JavaScript. Set \"allowJs\": true in the compilerOptions of " +
      (typed.includes("tsconfig.app.json") ? "tsconfig.app.json" : typed[0]) + " before importing them.");
  }
  protectState(".");
  const isBuilt = frontend.replace(/\/$/, "") !== "web";
  return {
    slug: slug.data, frontend, ...(notes.length && { notes }),
    next: options.vite ? ["npm install", "npm run dev"] : [...(isBuilt ? ["build the app into " + frontend] : []), "milk dev"],
  };
}
