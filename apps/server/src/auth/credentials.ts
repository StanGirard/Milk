import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import type { PoolClient } from "pg";
import type { Input } from "../../../../packages/core/src/index.js";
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

export type Enrollment = Input<"join"> | Input<"register">;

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

  const id = randomUUID();
  const user = await client.query(`
    INSERT INTO public."user" (id, name, email) VALUES ($1, $2, $3)
    ON CONFLICT (email) DO NOTHING`, [id, name, email]);
  if (user.rowCount) await client.query(`
    INSERT INTO public."account" (id, "accountId", "userId", "providerId", password)
    VALUES ($1, $2, $2, 'credential', $3)`, [randomUUID(), id, await hashPassword(input.password)]);
  // An account disabled everywhere cannot sign in to accept an invitation, so
  // it joins here. The caller checks the password on this same transaction.
  const member = await client.query(`
    INSERT INTO milk.workspace_members(user_id, is_admin, organization_id)
    SELECT id, $2, $3 FROM public."user" u WHERE email = $1
       AND NOT EXISTS (SELECT 1 FROM milk.workspace_members WHERE user_id = u.id AND NOT disabled)
    ON CONFLICT DO NOTHING`, [email, admin, organization]);
  if (!member.rowCount) fail(401);
}

// Both password changes and recovery invalidate every outstanding recovery
// link and CLI credential, including those for other organizations.
export async function revokeCredentials(client: PoolClient, userId: string) {
  await client.query(`DELETE FROM public.verification WHERE identifier = 'milk-reset' AND value = $1`, [userId]);
  await client.query(`UPDATE milk.cli_tokens SET revoked_at = now()
    WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
}
