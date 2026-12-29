import { readdirSync } from "node:fs";
import { save } from "./files.js";
import { fail } from "./errors.js";

// Only scaffold an empty app. Existing Vite projects can install the plugin
// separately without replacing a config, a package manifest or an entry.
export function viteStarter(slug: string, origin: string) {
  if (readdirSync(".").some(name => ![".git", ".gitignore", "AGENTS.md", "README.md", "DESIGN.md"].includes(name))) {
    fail("EXISTS", "Use --vite in a new directory. For an existing app run milk init --frontend dist and add @milk/vite to the existing Vite config.");
  }
  const json = (file: string, value: unknown) => save(file, JSON.stringify(value, null, 2) + "\n");
  json("package.json", {
    name: slug, private: true, type: "module", scripts: { build: "vite build", dev: "vite build && milk dev" },
    devDependencies: { "@milk/vite": origin + "/downloads/milk-vite.tgz", typescript: "~5.9.3", vite: "^7.3.8" },
  });
  json("tsconfig.json", { compilerOptions: {
    target: "ES2022", module: "ESNext", moduleResolution: "Bundler", types: ["vite/client"],
    strict: true, skipLibCheck: true, noEmit: true, allowJs: true, paths: { "@/*": ["./src/*"] },
  }, include: ["src", "milk"] });
  save("vite.config.ts", `import { defineConfig } from "vite";
import milk from "@milk/vite";

export default defineConfig({ plugins: [milk()] });
`);
  save("milk/schema.ts", `export default {
  tables: {
    notes: { visibility: "personal", columns: { sujet: "text", texte: "text" } },
  },
} as const;
`);
  save("index.html", `<!doctype html>
<html lang="fr"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mon carnet</title>
</head><body>
<main>
<header><span>${slug} / Notes privées</span><h1>Mon carnet.</h1></header>
<div class="composer">
  <label>Sujet<input id="sujet" maxlength="80" required placeholder="Une idée à garder"></label>
  <label>Note<textarea id="texte" maxlength="3000" rows="3" required></textarea></label>
  <div><button type="button" disabled>Enregistrer</button> <output role="status"></output></div>
</div>
<milk-table table="notes" label="Mes notes" columns="sujet,created_at" labels="Sujet|Ajout" detail="sujet,texte" live></milk-table>
</main><script type="module" src="./src/main.ts"></script>
</body></html>
`);
  save("src/main.ts", `import milk from "../milk/client.js";
import "./index.css";

const sujet = document.querySelector<HTMLInputElement>("#sujet")!;
const texte = document.querySelector<HTMLTextAreaElement>("#texte")!;
const action = document.querySelector("button")!;
const result = document.querySelector("output")!;
action.disabled = false;
action.onclick = async () => {
  if (!sujet.reportValidity() || !texte.reportValidity()) return;
  if (!sujet.value.trim() || !texte.value.trim()) {
    result.textContent = "Complétez le sujet et la note.";
    return;
  }
  action.disabled = sujet.disabled = texte.disabled = true;
  result.textContent = "Enregistrement…";
  try {
    const { error } = await milk.from("notes").insert({ sujet: sujet.value.trim(), texte: texte.value.trim() });
    if (error) { result.textContent = "Note non confirmée. Vérifiez la liste."; return; }
    sujet.value = texte.value = "";
    result.textContent = "Note enregistrée.";
  } finally {
    action.disabled = sujet.disabled = texte.disabled = false;
    sujet.focus();
  }
};
`);
  save("src/index.css", `:root { font: 16px/1.5 system-ui,sans-serif; background:#f4f3ea; color:#142f27;
  --milk-surface:#fffef9; --milk-border:#d5d9cd; --milk-accent:#155845; --milk-radius:10px }
body { margin:0 }
main { max-width:860px; padding:clamp(16px,5vw,60px); margin:auto }
header span { text-transform:uppercase; font:600 12px monospace; letter-spacing:.12em; overflow-wrap:anywhere }
h1 { margin:.12em 0 .45em; font:normal clamp(48px,8vw,82px)/1.12 Georgia,serif; letter-spacing:-.06em }
.composer { display:grid; gap:14px; padding:clamp(16px,3vw,26px); margin:0 0 18px; background:#e1e9d8; border-radius:10px }
label { display:grid; gap:4px; font-size:14px; font-weight:550; min-width:0 }
input,textarea,button { font:400 16px/1.5 system-ui; border:1px solid #aeb9a8; border-radius:6px; padding:10px 12px; min-width:0 }
textarea { resize:vertical }
button { color:#fff; background:#155845; padding-inline:20px; cursor:pointer }
button:disabled { opacity:.6; cursor:wait }
output { font-size:14px; margin-inline-start:8px }
:focus-visible { outline:3px solid #155845; outline-offset:3px }
milk-table::part(title) { font:normal 26px/1.2 Georgia,serif }
`);
}
