import { z } from "zod";
import { S3KeysSchema, SecretRefSchema, ProjectSelection, ProjectTarget } from "./secrets.js";
import { MAX_FILE_BYTES, SlugSchema } from "./project.js";

const appId = z.string().min(1).max(128);
const target = ProjectTarget;
export const ResourceProjects = z.array(target.extend({
  slug: SlugSchema, name: z.string(), ownerName: z.string(),
}));
export type ResourceProject = z.infer<typeof ResourceProjects>[number];
export const ResourceQuery = z.strictObject({ app: SlugSchema.optional(), manage: z.literal("1").optional() })
  .refine(value => !(value.app && value.manage));
export const ResourceSelection = ProjectSelection.nullable();
const revision = z.string().regex(/^[a-f0-9]{64}$/);
export const GrantResourceSchema = z.strictObject({ revision, allowed: ResourceSelection });
const access = z.strictObject({ revision, allowed: z.array(appId).nullable(), linked: z.array(appId) }).optional();
export type ResourceAccess = NonNullable<z.infer<typeof access>>;

const key = z.string().regex(/^re_[a-zA-Z0-9_-]{8,250}$/);
const address = z.email().max(254).toLowerCase();
const sender = z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}\p{M} ._’'-]+$/u);
const senderFields = z.strictObject({
  from: address, name: sender.optional(), recipients: z.enum(["members", "any"]),
});
export const SenderRefSchema = z.strictObject({ senderId: z.uuid() });
export const EmailConfigSchema = senderFields.extend({ senderId: z.uuid().optional() });
export const TeamSenderSchema = senderFields.extend({ access, senderId: z.uuid(), uses: z.int().nonnegative().optional(), attempts: z.int().nonnegative().optional() });
const reference = z.strictObject({ secret: SecretRefSchema });
export const SenderKeyInput = z.union([z.strictObject({ key }), reference]);
const teamSender = senderFields.extend({ allowed: ResourceSelection.optional() });
export const AddSenderSchema = z.union([teamSender.extend({ key }), teamSender.extend(reference.shape)]);
export type EmailConfig = z.infer<typeof EmailConfigSchema>;
export const ResendKeySchema = z.strictObject({ key: key.optional() });
export const MailKeyInput = z.union([ResendKeySchema, reference]);
export const ConfigureEmailSchema = z.union([
  senderFields.extend({ key: key.optional() }), senderFields.extend(reference.shape), SenderRefSchema,
]);
export const MailDomainsSchema = z.strictObject({
  restricted: z.boolean(), domains: z.array(z.strictObject({ name: z.string(), verified: z.boolean() })),
});
export const SendEmailSchema = z.strictObject({
  to: address, subject: z.string().trim().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/),
  text: z.string().trim().min(1).max(30000).regex(/^[^\x00]+$/),
  idempotencyKey: z.string().regex(/^[\w./:-]{1,128}$/).optional(),
});
export type SendEmail = z.infer<typeof SendEmailSchema>;
export const ReceiptSchema = z.strictObject({ id: z.string(), simulated: z.boolean() });

const bucket = z.string().min(3).max(63).regex(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/)
  .refine(value => !value.includes("..") && !/^\d+\.\d+\.\d+\.\d+$/.test(value));
export const S3SettingsSchema = z.strictObject({
  provider: z.literal("s3"),
  endpoint: z.url({ protocol: /^https$/ }).max(400).refine(value => {
    const url = URL.parse(value);
    return !!url && url.origin === value && url.protocol === "https:" && !url.port;
  }),
  region: z.string().regex(/^[a-z0-9-]{1,63}$/), bucket,
});
export type S3Settings = z.infer<typeof S3SettingsSchema>;
const local = z.strictObject({ provider: z.literal("milk") });
export const BucketRefSchema = z.strictObject({ bucketId: z.uuid() });
export const TeamBucketSchema = S3SettingsSchema.extend({ access, ...BucketRefSchema.shape, uses: z.int().nonnegative().optional() });
export const BucketKeyInput = z.union([S3KeysSchema, reference]);
// Match only the standard commercial AWS partition. Existing buckets keep
// accepting an arbitrary S3-compatible HTTPS endpoint.
export const awsEndpoint = (region: string) => "https://s3." + region + ".amazonaws.com";
const newBucket = z.strictObject({
  confirm: z.literal(true), app: SlugSchema.optional(),
  region: z.string().regex(/^(?:af|ap|ca|eu|il|me|mx|sa|us)-[a-z]{3,10}-[1-9]$/),
  bucket: z.string().regex(/^milk-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
});
export const ProvisionBucketSchema = z.union([newBucket.extend(S3KeysSchema.shape), newBucket.extend(reference.shape)]);
const teamBucket = S3SettingsSchema.extend({ allowed: ResourceSelection.optional() });
export const AddBucketSchema = z.union([teamBucket.extend(S3KeysSchema.shape), teamBucket.extend(reference.shape)]);
const privateBucket = z.union([S3SettingsSchema.extend(S3KeysSchema.shape), S3SettingsSchema.extend(reference.shape)]);
export const StorageSettingsSchema = z.discriminatedUnion("provider", [
  local, S3SettingsSchema.extend({ bucketId: z.uuid().optional() }),
]);
export type StorageSettings = z.infer<typeof StorageSettingsSchema>;
export const ConfigureStorageSchema = z.union([
  local, privateBucket, BucketRefSchema.extend({ provider: z.literal("team") }),
]);
export const serviceSwitch = z.strictObject({ service: z.enum(["email", "storage"]), enabled: z.boolean() });
export const ServiceOverviewSchema = z.strictObject({
  email: z.strictObject({
    declared: z.boolean(), enabled: z.boolean(), configured: z.boolean(), sent: z.int().nonnegative(),
    failed: z.int().nonnegative(), settings: EmailConfigSchema.optional(),
  }),
  storage: z.strictObject({
    visibility: z.enum(["personal", "team"]).optional(), enabled: z.boolean(), configured: z.boolean(),
    settings: StorageSettingsSchema.optional(), files: z.int().nonnegative(), bytes: z.int().nonnegative(), limit: z.int().positive(),
  }),
});
export type ServiceOverview = z.infer<typeof ServiceOverviewSchema>;

export const FileNameSchema = z.string().trim().min(1).max(180).regex(/^[^\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+$/)
  .refine(value => value !== "." && value !== "..");
export const FileTypeSchema = z.enum([
  "image/jpeg", "image/png", "image/webp", "image/gif", "image/avif",
  "application/pdf", "text/plain", "text/csv", "application/json", "application/octet-stream",
]);
export const UploadSchema = z.strictObject({
  name: FileNameSchema, type: FileTypeSchema,
  base64: z.base64().min(4).max(4 * Math.ceil(MAX_FILE_BYTES / 3)),
});
export const ListFilesSchema = z.strictObject({
  before: z.uuid().optional(), limit: z.int().min(1).max(100).optional(), imagesOnly: z.boolean().optional(),
});
export const FileIdSchema = z.strictObject({ id: z.uuid() });
export const StoredFileSchema = FileIdSchema.extend({
  name: FileNameSchema, type: FileTypeSchema, size: z.int().positive().max(MAX_FILE_BYTES), createdAt: z.iso.datetime(),
});
export type StoredFile = z.infer<typeof StoredFileSchema>;
