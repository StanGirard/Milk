import { posix } from "node:path";

// A map only affects the imports it actually resolves. Keep checking ordinary
// relative imports, including when a page also uses package aliases.
export function importMap() {
  const sources = new Map<string, Map<string, string>>();
  let count = 0;
  const relative = (name: string) => /^\.{1,2}\//.test(name);
  const local = (file: string, value: string) =>
    relative(value) ? "./" + posix.join(posix.dirname(file), value) : value;

  function add(text: string) {
    if (text.length > 256 * 1024) return false;
    const object = (value: unknown): value is Record<string, unknown> =>
      !!value && typeof value === "object" && !Array.isArray(value);
    function entries(scope: string, imports: unknown) {
      if (!object(imports)) return false;
      const key = local("", scope);
      const table = sources.get(key) ?? new Map<string, string>();
      for (const [from, to] of Object.entries(imports)) {
        if (++count > 512 || !from || typeof to !== "string" || !to ||
            (from.endsWith("/") && !to.endsWith("/"))) return false;
        const specifier = local("", from);
        if (!table.has(specifier)) table.set(specifier, to);
      }
      sources.set(key, table);
      return true;
    }
    try {
      const map: unknown = JSON.parse(text);
      if (!object(map)) return false;
      if ("imports" in map && !entries("", map.imports)) return false;
      if ("scopes" in map) {
        if (!object(map.scopes)) return false;
        for (const [scope, table] of Object.entries(map.scopes)) {
          if (!scope || !entries(scope, table)) return false;
        }
      }
      return true;
    } catch { return false; }
  }

  function* candidates(name: string) {
    yield name;
    for (let i = name.lastIndexOf("/"); i >= 0; i = name.lastIndexOf("/", i - 1)) {
      if (i + 1 < name.length) yield name.slice(0, i + 1);
      if (!i) break;
    }
  }

  function resolve(file: string, value: string) {
    if (!sources.size || value.length > 2048) return;
    const name = local(file, value);
    for (const scope of [...candidates("./" + file), ""]) {
      const table = sources.get(scope);
      if (!table?.size) continue;
      for (const prefix of candidates(name)) {
        const path = table.get(prefix);
        if (path !== undefined) return path + name.slice(prefix.length);
      }
    }
  }
  return { add, resolve };
}
