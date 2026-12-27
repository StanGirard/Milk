import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { PostgresDialect } from "kysely";
import type { PoolClient } from "pg";
import { claimInvitationHash, createOrganization } from "../auth/credentials.js";
import { MetadataStore } from "../base/index.js";
import type { IdentityOptions } from "./index.js";

interface Profile {
  sub: string;
  email: string;
  name?: string;
}

async function resolveUser(client: PoolClient, profile: Profile, signup: boolean, invitationHash?: string) {
  const { rows } = await client.query<{ userId: string; email: string }>(`
    SELECT a."userId", u.email FROM public.account a
    JOIN public."user" u ON u.id = a."userId"
    WHERE a."providerId" = 'google' AND a."accountId" = $1 FOR UPDATE OF u`, [profile.sub]);
  const email = profile.email.toLowerCase();
  if (rows.length) {
    const { userId, email: original } = rows[0];
    const active = await client.query(`
      SELECT 1 FROM milk.workspace_members WHERE user_id = $1 AND NOT disabled
      LIMIT 1 FOR SHARE`, [userId]);
    if (!active.rowCount) throw new Error("Account unavailable");
    // Identity follows Google's stable subject. The unique email constraint
    // rejects collisions and rolls back the transaction without linking users.
    if (original !== email) {
      await client.query(`
        UPDATE public."user" SET email = $1, "emailVerified" = true, "updatedAt" = now()
         WHERE id = $2`, [email, userId]);
    }
    return { id: userId, joined: false };
  }

  if ((!signup && !invitationHash) || !(await client.query("SELECT 1 FROM milk.workspace_members LIMIT 1")).rowCount) {
    throw new Error("Registration unavailable");
  }
  // Unique constraints on email and (providerId, accountId) also guard racing
  // callbacks. Never attach a new subject to an existing Milk user.
  const id = randomUUID();
  // Only a new identity consumes the invitation here. An existing account
  // returns to the portal and explicitly accepts after checking the address.
  const org = invitationHash
    ? await claimInvitationHash(client, invitationHash, email)
    : await createOrganization(client, "Mon organisation");
  if (!org) throw new Error("Invitation unavailable");
  await client.query(`
    INSERT INTO public."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)`,
    [id, profile.name?.trim() || "Membre", email]);
  await client.query(`
    INSERT INTO public.account (id, "accountId", "userId", "providerId")
    VALUES ($1, $2, $3, 'google')`, [randomUUID(), profile.sub, id]);
  await client.query(`
    INSERT INTO milk.workspace_members (organization_id, user_id, is_admin)
    VALUES ($1, $2, $3)`, [org, id, !invitationHash]);
  return { id, joined: !!invitationHash };
}

export function signIn({ pool, publicOrigin, secret }: IdentityOptions, profile: Profile, signup: boolean,
  invitationHash?: string) {
  return new MetadataStore(pool).transaction(async client => {
    const { id, joined } = await resolveUser(client, profile, signup, invitationHash);
    // As in password login, keep the adapter inside the membership transaction.
    const dialect = new PostgresDialect({
      pool: {
        options: {},
        async connect() {
          return { query: client.query.bind(client), release() {} };
        },
        async end() {},
      },
    });
    const secure = publicOrigin.startsWith("https:");
    const auth = betterAuth({
      database: { dialect, type: "postgres", transaction: false },
      baseURL: publicOrigin, secret, logger: { disabled: true },
      advanced: {
        useSecureCookies: secure,
        defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure },
      },
      plugins: [{
        id: "milk-google",
        endpoints: {
          // Private server call only. No user identifier from the request.
          finishGoogle: createAuthEndpoint("/milk-google", { method: "POST" }, async ctx => {
            const adapter = ctx.context.internalAdapter;
            const user = await adapter.findUserById(id);
            if (!user) throw new Error("Account unavailable");
            const session = await adapter.createSession(id);
            await setSessionCookie(ctx, { user, session });
            return ctx.json({ ok: true });
          }),
        },
      }],
    });
    const { headers } = await auth.api.finishGoogle({
      headers: new Headers({ origin: publicOrigin }), returnHeaders: true,
    });
    return { cookies: headers.getSetCookie(), joined };
  });
}
