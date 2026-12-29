import { z } from "zod";
import { AppAliasSchema, AppExportsSchema, AppImportsSchema } from "./exchanges.js";
import { ApiCallSchema, ApiNameSchema, ApiNamesSchema } from "./integrations.js";
import { jsonValue, record } from "./records.js";

export const SlugSchema = z.string().max(63).regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
export type Slug = z.infer<typeof SlugSchema>;

const path = z.string().min(1).refine((value) =>
  !/[\\:\x00-\x1f]/.test(value) &&
  value.split("/").every((part) => !["", ".", "..", "__proto__"].includes(part))
);
const directory = z.string().refine((value) => path.safeParse(value.replace(/\/$/, "")).success);
export const identifier = z.string().max(63).regex(/^[a-z][a-z0-9_]*$/);
// The SDK exposes these properties through proxies that must not be thenables.
const sdkName = (value: string) => value !== "then";
export const connectionAlias = identifier.refine(sdkName, "Reserved connection alias");
export const toolName = z.string().max(128).regex(/^[a-zA-Z0-9_.-]+$/).refine(sdkName, "Reserved tool name");
export const connectorId = z.string().regex(/^[a-z][a-z0-9_-]*@[1-9]\d*$/);
export const FilesSchema = record(path, z.base64());
export type Files = z.infer<typeof FilesSchema>;

const scalar = z.union([z.string().max(2048).regex(/^[^\0]*$/), z.number(), z.boolean(), z.null()]);
const conditions = record(identifier, scalar).refine(v => Object.keys(v).length > 0 && Object.keys(v).length <= 16);
const value = z.union([scalar, z.strictObject({ clock: z.enum(["now", "today"]) }), z.strictObject({
  aggregate: z.enum(["count", "sum", "avg", "min", "max"]), from: identifier,
  column: identifier.optional(), where: conditions.optional(),
})]);
const values = record(identifier, value).refine(v => Object.keys(v).length > 0 && Object.keys(v).length <= 24);
// Fields use explicit property names and zero-based array indexes. There
// is no expression evaluator. "$" selects the entire JSON result.
export const SnapshotPathSchema = z.string().max(256).refine(path => {
  if (path === "$") return true;
  const segments = path.split(".");
  return segments.length <= 24 && segments.every(part => /^[a-zA-Z0-9_@-]+$/.test(part) &&
    !["constructor", "prototype", "__proto__"].includes(part));
});
const apiSource = {
  api: ApiNameSchema, method: z.enum(["GET", "POST"]), input: ApiCallSchema.shape.input.optional(),
};
export const ScriptActionSchema = z.strictObject({
  type: z.literal("script"), table: identifier,
  code: z.string().max(16384).refine(code => !!code.trim() && !code.includes("\0") &&
    new TextEncoder().encode(code).length <= 16384, "Write a JavaScript function body up to 16 KiB."),
  source: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("api"), ...apiSource }),
    z.strictObject({ type: z.literal("rows"), table: identifier,
      columns: z.array(identifier).min(1).max(24).refine(list => new Set(list).size === list.length),
      limit: z.int().min(1).max(500) }),
  ]).optional(),
});
export type ScriptAction = z.infer<typeof ScriptActionSchema>;
export const ApiSnapshotSchema = z.strictObject({
  type: z.literal("api_snapshot"), ...apiSource, table: identifier,
  fields: record(identifier, SnapshotPathSchema).refine(v => Object.keys(v).length > 0 && Object.keys(v).length <= 24),
});
export type ApiSnapshot = z.infer<typeof ApiSnapshotSchema>;
export const JobSchema = z.strictObject({
  cron: z.string().trim().min(1).max(128), timezone: z.string().trim().min(1).max(100).optional(),
  action: z.discriminatedUnion("type", [
    ApiSnapshotSchema, ScriptActionSchema,
    z.strictObject({ type: z.literal("insert"), table: identifier, values }),
    z.strictObject({ type: z.literal("app_snapshot"), app: AppAliasSchema, table: identifier, column: identifier }),
    z.strictObject({
      type: z.literal("stripe_balance"), api: ApiNameSchema, table: identifier,
      currency: z.string().regex(/^[a-z]{3}$/), amountColumn: identifier, currencyColumn: identifier,
    }),
    z.strictObject({ type: z.literal("update"), table: identifier, values, where: conditions }),
  ]),
});
export type Job = z.infer<typeof JobSchema>;

export const ManifestSchema = z.strictObject({
  app: SlugSchema,
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  frontend: directory,
  design: path.optional(),
  services: z.strictObject({
    jobs: record(identifier, JobSchema).refine(map => Object.keys(map).length <= 12 &&
      !Object.hasOwn(map, "constructor") && !Object.hasOwn(map, "prototype")).optional(),
    api: ApiNamesSchema.optional(),
    exports: AppExportsSchema.optional(),
    imports: AppImportsSchema.optional(),
    email: z.literal(true).optional(),
    storage: z.strictObject({ visibility: z.enum(["personal", "team"]) }).optional(),
    database: z.strictObject({ schema: path, seed: path.optional() }).optional(),
  }).optional(),
  connections: record(connectionAlias, z.strictObject({
    connector: connectorId,
    identity: z.literal("viewer"),
    allow: z.array(toolName).min(1),
  })).optional(),
});
export type Manifest = z.infer<typeof ManifestSchema>;

const column = identifier.refine((key) => !["id", "user_id", "created_at"].includes(key));
export const DatabaseSchemaSchema = z.strictObject({
  tables: record(identifier, z.strictObject({
    visibility: z.enum(["personal", "team", "report"]),
    columns: record(column, z.enum(["text", "number", "boolean", "json"])),
  })),
});
export type DatabaseSchema = z.infer<typeof DatabaseSchemaSchema>;
export const SeedSchema = record(identifier, z.array(record(column, jsonValue)));
export type Seed = z.infer<typeof SeedSchema>;

export const DemoConfigSchema = z.strictObject({
  enabled: z.boolean().default(false),
  fixturesDir: z.string().min(1).optional(),
}).refine(({ enabled, fixturesDir }) => !enabled || !!fixturesDir);
export type DemoConfig = z.infer<typeof DemoConfigSchema>;

export const MAX_FILES = 1000;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
export const MAX_ASSET_BYTES = 20 * 1024 * 1024;
export const MAX_DEPLOY_BYTES = 44 * 1024 * 1024;

// Input is a FilesSchema result. Count decoded bytes without allocating a second tree.
export function validateFiles(files: Files, kind: "source" | "assets"): boolean {
  const limit = kind === "source" ? MAX_SOURCE_BYTES : MAX_ASSET_BYTES;
  const values = Object.values(files);
  if (values.length > MAX_FILES) return false;
  let total = 0;
  for (const value of values) {
    const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
    const size = value.length / 4 * 3 - padding;
    total += size;
    if (size > MAX_FILE_BYTES || total > limit) return false;
  }
  return true;
}
