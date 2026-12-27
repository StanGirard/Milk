import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import type { Pool } from "pg";
import type { Input } from "../../../../packages/core/src/index.js";
import { MetadataStore } from "../base/index.js";
import { fail } from "./http.js";

export function issue() {
  return randomBytes(32).toString("base64url");
}

export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export async function enroll(pool: Pool, bootstrapToken: string | undefined, input: Input<"join">) {
  const { password, token } = input;
  const email = input.email.toLowerCase();
  const name = input.name.trim();
  if (!name || password.length < 8 || password.length > 128) fail(400);

  const hash = digest(token);
  const bootstrap = bootstrapToken && timingSafeEqual(Buffer.from(hash), Buffer.from(digest(bootstrapToken)));
  await new MetadataStore(pool).transaction(async client => {
    if (bootstrap) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('milk.bootstrap'), 1)");
      if ((await client.query("SELECT 1 FROM milk.workspace_members LIMIT 1")).rowCount) fail(401);
    } else {
      const claim = await client.query(`
        UPDATE milk.invites SET used_at = now()
         WHERE token_hash = $1 AND used_at IS NULL AND expires_at > clock_timestamp()
           AND (email IS NULL OR email = $2)`, [hash, email]);
      if (!claim.rowCount) fail(401);
    }

    // Write Better Auth's credential pair with membership and claim in one commit.
    // The public sign-up API is disabled. Sign-in and session issuance stay in Better Auth.
    const id = randomUUID();
    const user = await client.query(`
      INSERT INTO public."user" (id, name, email) VALUES ($1, $2, $3)
      ON CONFLICT (email) DO NOTHING`, [id, name, email]);
    if (!user.rowCount) fail(401);
    await client.query(`
      INSERT INTO public."account" (id, "accountId", "userId", "providerId", password)
      VALUES ($1, $2, $2, 'credential', $3)`, [randomUUID(), id, await hashPassword(password)]);
    await client.query("INSERT INTO milk.workspace_members(user_id, is_admin) VALUES ($1, $2)",
      [id, Boolean(bootstrap)]);
  });
}

export async function bearerSubject(pool: Pool, header: string) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header);
  if (!match) fail(401);
  const { rows } = await pool.query<{ user_id: string }>(`
    SELECT user_id FROM milk.cli_tokens
     WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`, [digest(match[1])]);
  return rows[0]?.user_id ?? fail(401);
}
