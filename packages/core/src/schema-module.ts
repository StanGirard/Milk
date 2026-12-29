// Node only. Reading a model must never resolve an import or run project code.
import { parse, type Node } from "acorn";
import type { SchemaChange } from "./schema-change.js";

export const modelPaths = ["milk/schema.js", "milk/schema.ts", "milk/schema.yaml", "milk/schema.yml", "milk/schema.json"];
export class ModelError extends Error {}

export function schemaModule(file: string, text: string, frontend?: string) {
  // Before modules were supported Milk allowed YAML with arbitrary extensions.
  if (!/\.[cm]?[jt]s$/.test(file) || !/\bexport\b(?!\s*:)/.test(text)) return;
  if (frontend && file.startsWith(frontend.replace(/\/$/, "") + "/")) {
    throw new ModelError(file + " belongs outside the published frontend. Move it to milk/schema.js or milk/schema.ts.");
  }
  function invalid(line = 1): never {
    throw new ModelError(file + ":" + line +
      " · Export one default object with unique keys, nested objects and literal strings. Imports, expressions and calls are not supported.");
  }
  // Support the optional TS literal assertion without changing object offsets.
  const source = file.endsWith("ts") ? text.replace(/}\s+as\s+const(?=\s*;?\s*$)/, "}") : text;
  const parseProgram = () => {
    try { return parse(source, { ecmaVersion: 2022, sourceType: "module", locations: true }); }
    catch (error) {
      const { loc } = error as { loc?: { line?: number } };
      return invalid(loc?.line);
    }
  };
  const program = parseProgram();
  const top = program.body[0];
  if (!top || top.type !== "ExportDefaultDeclaration" || top.declaration.type !== "ObjectExpression" || program.body.length !== 1) {
    invalid(program.body[1]?.loc?.start.line ?? top?.loc?.start.line);
  }
  const offsets = new Map<string, { start: number; empty: boolean }>();
  function literal(node: Node, path: string[]): unknown {
    if (node.type === "Literal" && "value" in node && typeof node.value === "string") return node.value;
    if (node.type !== "ObjectExpression" || path.length > 4) invalid(node.loc?.start.line);
    const object = node as import("acorn").ObjectExpression;
    offsets.set(JSON.stringify(path), { start: node.start + 1, empty: !object.properties.length });
    const output: Record<string, unknown> = Object.create(null);
    for (const field of object.properties) {
      if (field.type !== "Property" || field.kind !== "init" || field.computed || field.shorthand || field.method) invalid(field.loc?.start.line);
      const key = field.key.type === "Identifier" ? field.key.name : field.key.type === "Literal" ? field.key.value : undefined;
      if (typeof key !== "string" || key === "__proto__" || Object.hasOwn(output, key)) invalid(field.loc?.start.line);
      output[key] = literal(field.value, [...path, key]);
    }
    return output;
  }
  const value = literal(top.declaration, []);
  // For additive edits from other Milk features, preserve comments and as const.
  function add(change: SchemaChange) {
    const { table, columns } = change;
    const create = change.type === "createTable";
    const path = create ? ["tables"] : ["tables", table, "columns"];
    const at = offsets.get(JSON.stringify(path));
    if (!at) invalid();
    const entries = create ? { [table]: { visibility: change.visibility, columns } } : columns;
    const prefix = " " + JSON.stringify(entries).slice(1, -1) + (at.empty ? " " : ", ");
    return text.slice(0, at.start) + prefix + text.slice(at.start);
  }
  return { value, add };
}
