import { z } from "zod";

// A user's approval is for the projects *and* owners seen in the picker.
const projectId = z.string().min(1).max(128).regex(/^[^\0]+$/);
export const ProjectTarget = z.strictObject({ id: projectId, ownerId: projectId });
export const ProjectSelection = z.array(ProjectTarget).max(1000)
  .refine(rows => new Set(rows.map(r => r.id)).size === rows.length);

export const VariableNameSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,62}$/);
export const S3KeysSchema = z.strictObject({
  accessKeyId: z.string().regex(/^[A-Za-z0-9_~-]{3,256}$/),
  secretAccessKey: z.string().regex(/^[!-~]{8,1024}$/),
});
export type S3Keys = z.infer<typeof S3KeysSchema>;

export const SecretRefSchema = z.strictObject({ id: z.uuid(), revision: z.uuid() });
export type SecretRef = z.infer<typeof SecretRefSchema>;
export const SecretValueSchema = z.union([
  z.string().min(1).max(4096).regex(/^[^\0]+$/)
    .refine(text => !/\p{Surrogate}/u.test(text) && new TextEncoder().encode(text).length <= 4096),
  S3KeysSchema,
]);
export type SecretValue = z.infer<typeof SecretValueSchema>;
const scope = { app: z.string().min(1).max(63).optional() };
export const CreateSecretSchema = z.strictObject({ ...scope, name: VariableNameSchema, value: SecretValueSchema, returnRef: z.literal(true).optional() });
export const RemoveSecretSchema = z.strictObject({ ...scope, revision: z.uuid() });
export const RotateSecretSchema = RemoveSecretSchema.extend({ value: SecretValueSchema, confirmAccountChange: z.literal(true).optional() });
export const SecretInfoSchema = SecretRefSchema.extend({
  name: VariableNameSchema, updatedAt: z.iso.datetime(), kind: z.enum(["text", "s3"]),
  destination: z.string().nullable(), uses: z.array(z.string()),
});
export type SecretInfo = z.infer<typeof SecretInfoSchema>;
