import type { Identifier, Literal, Node, Pattern, Program } from "acorn";

type Location = { file: string; line: number };
type Exports = { names: Set<string>; star: boolean };
const name = (node: Identifier | Literal) => node.type === "Identifier" ? node.name : String(node.value);

function bindings(pattern: Pattern, names: Set<string>) {
  switch (pattern.type) {
    case "Identifier": names.add(pattern.name); break;
    case "AssignmentPattern": bindings(pattern.left, names); break;
    case "RestElement": bindings(pattern.argument, names); break;
    case "ArrayPattern":
      for (const element of pattern.elements) if (element) bindings(element, names);
      break;
    case "ObjectPattern":
      for (const property of pattern.properties) {
        bindings(property.type === "RestElement" ? property : property.value as Pattern, names);
      }
  }
}

// Index only small pieces of each reachable module, not its AST. An import
// can precede its target or be part of a cycle. Star exports are conservative:
// they may supply other names, but never a default.
export function moduleIndex() {
  const sources = new Map<string, Exports>();
  const uses: { at: Location; source: string; symbol: string }[] = [];
  function record(tree: Program, file: string | undefined, where: (node: Node) => Location,
    resolve: (node: Node, source: string) => string | undefined) {
    const names = new Set<string>();
    let star = false;
    for (const item of tree.body) {
      if (item.type === "ExportDefaultDeclaration") names.add("default");
      if (item.type !== "ImportDeclaration" && item.type !== "ExportNamedDeclaration" && item.type !== "ExportAllDeclaration") continue;
      const source = item.source && resolve(item, String(item.source.value));
      if (item.type === "ExportAllDeclaration") {
        if (item.exported) names.add(name(item.exported));
        else star = true;
        continue;
      }
      if (item.type === "ExportNamedDeclaration" && item.declaration) {
        const declaration = item.declaration;
        if (declaration.type === "VariableDeclaration") {
          for (const { id } of declaration.declarations) bindings(id, names);
        } else if (declaration.id) names.add(declaration.id.name);
      }
      for (const spec of item.specifiers) {
        if (spec.type === "ExportSpecifier") names.add(name(spec.exported));
        if (!source || spec.type === "ImportNamespaceSpecifier" || uses.length >= 10000) continue;
        const symbol = spec.type === "ExportSpecifier" ? name(spec.local)
          : spec.type === "ImportDefaultSpecifier" ? "default" : name(spec.imported);
        uses.push({ at: where(spec), source, symbol });
      }
    }
    if (file) sources.set(file, { names, star });
  }
  function check(report: (at: Location, message: string) => void) {
    for (const { at, source, symbol } of uses) {
      const exports = sources.get(source);
      if (!exports || exports.names.has(symbol) || (exports.star && symbol !== "default")) continue;
      const missing = symbol === "default" ? "default export" : "named export " + JSON.stringify(symbol.slice(0, 64));
      report(at, JSON.stringify(source.slice(0, 120)) + " has no " + missing +
        ". Match the import to its exports or update the module.");
    }
  }
  return { record, check };
}
