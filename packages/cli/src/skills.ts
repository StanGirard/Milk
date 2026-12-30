import { join } from "node:path";
import { kit } from "../../kit/src/catalog.js";
import { originOf } from "./api.js";
import { fail } from "./errors.js";
import { localRoot, optional, read, save } from "./files.js";
import { currentOrigin } from "./workflow.js";

type Options = { project?: string; codex?: string; origin?: string };
const json = (value: object) => JSON.stringify(value, null, 2) + "\n";

// The plugin can be handed to the team. Credentials belong to the client’s
// connection setup and are never written to the generated marketplace.
export function skills(name: string | undefined, options: Options) {
  const { project, codex, origin } = options;
  if ((codex && project) || (origin && !codex) || (name && (project || codex))) {
    fail("USAGE", "Read a skill by name, export project skills or create a Codex plugin. Choose one operation.");
  }
  if (name) {
    const found = kit.skills.find(item => item.frontmatter.name === name);
    if (!found) fail("UNKNOWN_SKILL", "Choose a name from milk skills.");
    return { ...found.frontmatter, content: found.text };
  }
  if (!project && !codex) return { skills: kit.skills.map(item => item.frontmatter),
    next: "Read a skill with milk skills milk-build. Use --project codex or --project claude for this repository. Use --codex <directory> for a private MCP plugin." };
  if (project && !["codex", "claude"].includes(project)) fail("USAGE", "Choose --project codex or --project claude.");
  const root = localRoot(codex ?? ".");
  const files = new Map<string, string>();
  const path = codex ? "plugins/milk/skills" : project === "codex" ? ".agents/skills" : ".claude/skills";
  for (const { frontmatter, text } of kit.skills) files.set(path + "/" + frontmatter.name + "/SKILL.md", text);
  if (codex) {
    const url = (origin ? originOf(origin) : currentOrigin()) + "/mcp";
    // Codex CLI 0.179 accepts the portable manifest but omits the MCP entry
    // with fixed bearer auth. Its compatibility format resolves the env var.
    files.set("plugins/milk/.codex-plugin/plugin.json", json({
      name: "milk", version: "1.10.1", description: "Build, check and release internal apps with Milk.",
      skills: "./skills/", mcpServers: "./.mcp.json",
    }));
    files.set("plugins/milk/.mcp.json", json({
      mcpServers: { milk: { type: "http", url, bearer_token_env_var: "MILK_TOKEN" } },
    }));
    files.set(".agents/plugins/marketplace.json", json({
      name: "milk-local", interface: { displayName: "Milk" },
      plugins: [{ name: "milk", source: { source: "local", path: "./plugins/milk" },
        policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" }],
    }));
  }
  const added: string[] = [];
  for (const [file, text] of files) {
    const target = join(root, file);
    if (!optional(target)) added.push(file);
    else if (!read(target).equals(Buffer.from(text))) {
      fail("EXISTS", "Keep your local edits to " + file + ". Choose a new directory or reconcile the files first.");
    }
  }
  for (const file of added) save(join(root, file), files.get(file)!);
  return { root, added, next: codex ? [
    "Register this directory with codex plugin marketplace add <directory>.",
    "Run codex plugin add milk@milk-local. Start Codex with MILK_TOKEN provided by your secret manager.",
  ] : ["Start a new session in this project. The five skills use the existing Milk connection."] };
}
