import { z } from "zod";

// Keep the v1 identity response stable. Optional services and membership
// selection evolve independently of the CLI and the embedded player.
export const PortalOptionsSchema = z.strictObject({
  signup: z.boolean(),
  google: z.boolean(),
  email: z.boolean(),
  domains: z.boolean(),
});
export type PortalOptions = z.infer<typeof PortalOptionsSchema>;

export const OrganizationNameSchema = z.string().trim().min(1).max(120).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
const id = z.string().regex(/^[a-zA-Z0-9_-]+$/);
export const OrganizationSchema = z.strictObject({ id, name: OrganizationNameSchema, isAdmin: z.boolean() });
export type Organization = z.infer<typeof OrganizationSchema>;
export const MembershipsSchema = z.strictObject({
  current: id,
  organizations: z.array(OrganizationSchema),
  destination: id.optional(),
  loginProvider: z.literal("google").optional(),
}).refine(({ current, organizations, destination }) =>
  organizations.some(org => org.id === current) &&
  (!destination || organizations.some(org => org.id === destination)));
export type Memberships = z.infer<typeof MembershipsSchema>;

export const AudienceSchema = z.strictObject({ organization: z.boolean() });
