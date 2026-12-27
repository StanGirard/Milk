import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { OrganizationNameSchema, routes, type Input } from "../../../../packages/core/src/index.js";
import { fail } from "./http.js";

export function issue() {
  return randomBytes(32).toString("base64url");
}

export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function bearerHash(header: string) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header);
  return match ? digest(match[1]) : fail(401);
}

export const organizationName = OrganizationNameSchema;
export const registration = routes.login.input.extend({
  name: organizationName.regex(/\p{L}/u).regex(/^[\p{L}\p{M}\p{Zs}.'’·\p{Pd}]+$/u),
  email: z.email().max(254),
  password: z.string().min(8).max(128),
  organization: organizationName,
});

export async function createOrganization(client: PoolClient, name: string) {
  const id = randomUUID();
  await client.query("INSERT INTO milk.organizations(id, name) VALUES ($1, $2)", [id, name]);
  return id;
}

export async function claimInvite(client: PoolClient, token: string, email: string) {
  return claimInvitationHash(client, digest(token), email);
}

export async function claimInvitationHash(client: PoolClient, hash: string, email: string) {
  const claim = await client.query<{ organization_id: string }>(`
    UPDATE milk.invites SET used_at = now()
     WHERE token_hash = $1 AND used_at IS NULL AND expires_at > clock_timestamp()
       AND (email IS NULL OR email = $2) RETURNING organization_id`, [hash, email.toLowerCase()]);
  return claim.rows[0]?.organization_id;
}

export type Enrollment = Input<"join"> | z.infer<typeof registration>;

export async function enroll(client: PoolClient, bootstrapToken: string | undefined, input: Enrollment) {
  const email = input.email.toLowerCase();
  const name = input.name.trim();
  if (!name || input.password.length < 8 || input.password.length > 128) fail(400);

  let organization: string;
  let admin = false;
  if ("organization" in input) {
    const initialized = await client.query("SELECT 1 FROM milk.workspace_members LIMIT 1");
    if (!initialized.rowCount) fail(403);
    organization = await createOrganization(client, input.organization);
    admin = true;
  } else if (bootstrapToken && timingSafeEqual(Buffer.from(digest(input.token)), Buffer.from(digest(bootstrapToken)))) {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('milk.bootstrap'), 1)");
    if ((await client.query("SELECT 1 FROM milk.workspace_members LIMIT 1")).rowCount) fail(401);
    organization = "default";
    admin = true;
  } else {
    organization = await claimInvite(client, input.token, email) ?? fail(401);
  }

  // The caller signs in through Better Auth on this same transaction.
  const id = randomUUID();
  const user = await client.query(`
    INSERT INTO public."user" (id, name, email) VALUES ($1, $2, $3)
    ON CONFLICT (email) DO NOTHING`, [id, name, email]);
  if (!user.rowCount) fail(401);
  await client.query(`
    INSERT INTO public."account" (id, "accountId", "userId", "providerId", password)
    VALUES ($1, $2, $2, 'credential', $3)`, [randomUUID(), id, await hashPassword(input.password)]);
  await client.query("INSERT INTO milk.workspace_members(user_id, is_admin, organization_id) VALUES ($1, $2, $3)",
    [id, admin, organization]);
}
