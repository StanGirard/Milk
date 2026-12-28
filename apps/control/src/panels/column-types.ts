import type { DatabaseSchema } from "../../../../packages/core/src/index.js";

type Column = DatabaseSchema["tables"][string]["columns"][string];
export const columnTypes: Record<Column, string> = {
  text: "Texte",
  number: "Nombre",
  boolean: "Vrai ou faux",
  json: "JSON",
};
