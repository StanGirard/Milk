import { z } from "zod";
import { identifier, type DatabaseSchema, type Seed } from "./project.js";
import { record } from "./records.js";

// These names change how PostgREST parses paths/filters, or identify system columns.
export const reservedNames = [
  "constructor", "prototype", "rpc", "select", "columns", "on_conflict",
  "order", "limit", "offset", "and", "or", "ctid", "oid", "xmin", "xmax",
  "cmin", "cmax", "tableoid",
];
export const generatedColumns = ["id", "user_id", "created_at"];
const table = identifier.refine(name => !reservedNames.includes(name));
const column = table.refine(name => !generatedColumns.includes(name));
const columns = record(column, z.enum(["text", "number", "boolean", "json"]))
  .refine(fields => Object.keys(fields).length > 0);

// An editor submits additions to one revision, never a replacement for the existing definition.
export const SchemaChangeSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("createTable"), table, visibility: z.enum(["personal", "team", "report"]),
    columns, examples: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal("addColumns"), table, columns }),
]);
export type SchemaChange = z.infer<typeof SchemaChangeSchema>;

// The preview seed and the local job simulator share deterministic synthetic rows.
export function exampleRows(columns: DatabaseSchema["tables"][string]["columns"]): Seed[string] {
  return [1, 2, 3].map(index => Object.fromEntries(Object.entries(columns).map(([field, type]) =>
    [field, type === "number" ? index * 10 : type === "boolean" ? index !== 2 :
      type === "json" ? { exemple: index } : "Exemple " + index])));
}
