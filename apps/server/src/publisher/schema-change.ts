import { Document, parseDocument } from "yaml";
import { ManifestSchema, SeedSchema, type Manifest } from "../../../../packages/core/src/index.js";
import { exampleRows, type SchemaChange } from "../../../../packages/core/src/schema-change.js";
import { schemaModule } from "../../../../packages/core/src/schema-module.js";
import { definition } from "../data/validation.js";
import { fail } from "./errors.js";

const encode = (text: string) => Buffer.from(text).toString("base64");
const decode = (file: string) => Buffer.from(file, "base64").toString("utf8");
const json = (value: unknown) => encode(JSON.stringify(value, null, 2) + "\n");

// Apply only additive edits to the exact source revision selected in Studio.
// The regular publication path still validates the archive, seed and installed database.
export function applySchemaChange(change: SchemaChange, source: Record<string, string>, manifest: Manifest): Manifest {
  const db = manifest.services?.database;
  const frontend = manifest.frontend.replace(/\/$/, "") + "/";
  const folder = frontend === "milk/" ? "database/" : "milk/";
  const file = (existing: string | undefined, basename: string) => {
    const path = existing ?? folder + basename;
    if (path.startsWith(frontend) || path === manifest.design || path === "milk/fixtures.json" ||
        (!existing && Object.hasOwn(source, path))) {
      fail(409, "SCHEMA_FILE_CONFLICT", "Use a separate database file outside the frontend");
    }
    return path;
  };
  const path = file(db?.schema, "schema.yaml");
  const model = db && schemaModule(path, decode(source[path]), manifest.frontend);
  const document = model ? new Document(model.value) : db ? parseDocument(decode(source[path]), { logLevel: "error" }) : new Document({ tables: {} });
  const { tables } = definition(document.toJS({ maxAliasCount: 0 }));
  const { table, columns } = change;
  const exists = Object.hasOwn(tables, table);
  const updated: Record<string, string> = {};
  let seed = db?.seed;
  if (change.type === "createTable") {
    if (exists) fail(409, "TABLE_EXISTS", "Select a new table name");
    document.setIn(["tables", table], { visibility: change.visibility, columns });
    if (change.examples) {
      seed = file(db?.seed, "seed.json");
      if (seed === path) fail(409, "SCHEMA_FILE_CONFLICT", "Separate the schema from the seed");
      const previous = db?.seed ? SeedSchema.parse(JSON.parse(decode(source[seed]))) : {};
      if (Object.hasOwn(previous, table)) fail(409, "SEED_EXISTS", "This table already has preview examples");
      updated[seed] = json({ ...previous, [table]: exampleRows(columns) });
    }
  } else {
    if (!exists) fail(409, "TABLE_NOT_FOUND", "Select a table in this revision");
    for (const [name, type] of Object.entries(columns)) {
      if (Object.hasOwn(tables[table].columns, name)) fail(409, "COLUMN_EXISTS", "Select a new column name");
      document.setIn(["tables", table, "columns", name], type);
    }
  }
  const next = definition(document.toJS({ maxAliasCount: 0 }));
  // PostgreSQL caps tables at 1,600 columns, including Milk's three generated fields.
  if (Object.keys(next.tables[table].columns).length > 1597) fail(400, "COLUMN_LIMIT", "Too many columns");
  updated[path] = model ? encode(model.add(change)) : /\.json$/i.test(path) ? json(next) : encode(document.toString());
  if (!db || seed !== db.seed) {
    const config = parseDocument(decode(source["milk.yaml"]), { logLevel: "error" });
    if (!db) config.setIn(["services", "database", "schema"], path);
    if (seed) config.setIn(["services", "database", "seed"], seed);
    manifest = ManifestSchema.parse(config.toJS({ maxAliasCount: 0 }));
    updated["milk.yaml"] = encode(config.toString());
  }
  Object.assign(source, updated);
  return manifest;
}
