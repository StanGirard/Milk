import { readFileSync } from "node:fs";
import { parse } from "yaml";

// All files are from the same trusted checkout as the server. No user-supplied
// paths or network reads, including in an offline CLI and local Milk image.
export function readKit() {
  const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const registry = path => read("examples/registry/" + path);
  const items = JSON.parse(registry("registry.json")).items.map(item => ({
    name: item.name, title: item.title, description: item.description, input: item.meta.input,
    dependencies: (item.registryDependencies ?? []).map(name => name.replace(/^@milk\//, "")),
    files: item.files.map(({ path, target }) => {
      if (!/^src\/[a-z0-9-]+\.(js|css)$/.test(path) || target !== "src/milk-ui/" + path.slice(4)) {
        throw Error("Unexpected registry target " + target);
      }
      return { file: path.slice(4), content: registry(path) };
    }),
  }));
  const skills = ["milk-build", "milk-design", "milk-data", "milk-services", "milk-verify"].map(name => {
    const text = read("skills/" + name + "/SKILL.md");
    const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
    const frontmatter = header && parse(header[1], { maxAliasCount: 0 });
    if (frontmatter?.name !== name || !frontmatter.description || Object.keys(frontmatter).length !== 2) {
      throw Error("Invalid skill " + name);
    }
    return { frontmatter, text };
  });
  return { items, skills, license: registry("LICENSE") };
}

export function kitDefine() {
  return { __MILK_KIT__: JSON.stringify(JSON.stringify(readKit())) };
}
