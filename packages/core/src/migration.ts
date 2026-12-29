import type { DatabaseSchema } from "./project.js";

// Compare the way the data service does. Published fields can only grow.
export function schemaChanges(previous: DatabaseSchema, next: DatabaseSchema) {
  const problems: string[] = [];
  for (const [name, table] of Object.entries(previous.tables)) {
    if (!Object.hasOwn(next.tables, name)) {
      problems.push("table " + name + " was removed");
      continue;
    }
    const target = next.tables[name];
    if (target.visibility !== table.visibility) {
      problems.push("table " + name + " changed from " + table.visibility + " to " + target.visibility);
    }
    for (const [key, type] of Object.entries(table.columns)) {
      if (!Object.hasOwn(target.columns, key)) problems.push("column " + name + "." + key + " was removed");
      else if (target.columns[key] !== type) {
        problems.push("column " + name + "." + key + " changed from " + type + " to " + target.columns[key]);
      }
    }
  }
  return problems;
}

// The preview database of an unpublished app is not a migration baseline.
// Only compare with a live revision and let activation recheck under lock.
export function migrationPlan(current: { version: number; schema: DatabaseSchema | null }, wanted?: DatabaseSchema,
  installed?: DatabaseSchema) {
  const previous = current.version ? current.schema : null;
  if (!wanted) return { status: previous ? "disable" as const : "unchanged" as const, version: current.version,
    create: [], add: [], conflicts: [] };
  const conflicts = previous ? schemaChanges(previous, wanted) : [];
  const create: string[] = [], add: string[] = [], restore: string[] = [];
  for (const [name, table] of Object.entries(wanted.tables)) {
    const existing = previous?.tables[name];
    // A rollback or disabling the DB hides later fields. Check only names
    // proposed by the editor and never enumerate the physical schema.
    const stored = installed?.tables[name];
    if (!existing && !stored) create.push(name);
    if (!existing && stored) {
      if (stored.visibility !== table.visibility) conflicts.push("table " + name + " conflicts with its earlier visibility");
      else restore.push(name);
    }
    for (const [key, type] of Object.entries(table.columns)) {
      if (existing && Object.hasOwn(existing.columns, key)) continue;
      const path = name + "." + key;
      if (!stored || !Object.hasOwn(stored.columns, key)) add.push(path + " " + type);
      else if (stored.columns[key] !== type) conflicts.push("column " + path + " conflicts with its earlier type");
      else restore.push(path);
    }
  }
  return { version: current.version, status: conflicts.length ? "incompatible" as const :
    create.length || add.length || restore.length ? "additive" as const : "unchanged" as const,
    create, add, ...(restore.length && { restore }), conflicts };
}
