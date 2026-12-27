import { z } from "zod";

export const SlugSchema = z.string().max(63).regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
export type Slug = z.infer<typeof SlugSchema>;

const path = z.string().min(1).refine((value) =>
  !/[\\:\x00-\x1f]/.test(value) &&
  value.split("/").every((part) => !["", ".", "..", "__proto__"].includes(part))
);
const directory = z.string().refine((value) => path.safeParse(value.replace(/\/$/, "")).success);
export const identifier = z.string().max(63).regex(/^[a-z][a-z0-9_]*$/);
export const toolName = z.string().max(128).regex(/^[a-zA-Z0-9_.-]+$/);
export const connectorId = z.string().regex(/^[a-z][a-z0-9_-]*@[1-9]\d*$/);
// Zod records silently discard __proto__. Reject it before parsing so a
// checkout can never silently lose a submitted file.
export const FilesSchema = z.custom<Record<string, string>>((value) =>
  typeof value === "object" && value !== null && !Object.hasOwn(value, "__proto__")
).pipe(z.record(path, z.base64()));
export type Files = z.infer<typeof FilesSchema>;

export const ManifestSchema = z.strictObject({
  app: SlugSchema,
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  frontend: directory,
  design: path.optional(),
  services: z.strictObject({
    database: z.strictObject({ schema: path, seed: path.optional() }).optional(),
  }).optional(),
  connections: z.record(identifier, z.strictObject({
    connector: connectorId,
    identity: z.literal("viewer"),
    allow: z.array(toolName).min(1),
  })).optional(),
});
export type Manifest = z.infer<typeof ManifestSchema>;

const column = identifier.refine((key) => !["id", "user_id", "created_at"].includes(key));
export const DatabaseSchemaSchema = z.strictObject({
  tables: z.record(identifier, z.strictObject({
    visibility: z.enum(["personal", "team"]),
    columns: z.record(column, z.enum(["text", "number", "boolean", "json"])),
  })),
});
export type DatabaseSchema = z.infer<typeof DatabaseSchemaSchema>;
export const SeedSchema = z.record(identifier, z.array(z.record(column, z.json())));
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
