import { PublicFieldsSchema, type DatabaseSchema, type Output } from "../../../../packages/core/src/index.js";
import { definition, revisionSchema } from "./validation.js";

type Fields = Output<"publicAccess">["fields"];

export function sharedColumns(schema: DatabaseSchema | null, selection: unknown) {
  const available: Fields = {};
  const fields: Fields = {};
  const selected = PublicFieldsSchema.parse(selection ?? {});
  for (const [table, spec] of Object.entries(schema?.tables ?? {})) {
    if (spec.visibility !== "team" || !Object.keys(spec.columns).length) continue;
    available[table] = Object.keys(spec.columns);
    if (!Object.hasOwn(selected, table)) continue;
    const visible = selected[table].filter(name => Object.hasOwn(spec.columns, name));
    if (visible.length) fields[table] = visible;
  }
  return { available, fields };
}

export function visibleColumns(row: { db_schema: unknown; file: string | null; fields: unknown }) {
  const schema = row.db_schema ? definition(row.db_schema) : row.file ? revisionSchema(row.file) : null;
  return sharedColumns(schema, row.fields);
}
