import type { BetterAuthOptions } from "better-auth";
import { PostgresDialect } from "kysely";
import type { PoolClient } from "pg";

export function sessionSettings(publicOrigin: string, secret: string) {
  const url = new URL(publicOrigin);
  const secure = url.protocol === "https:";
  const local = url.protocol === "http:" && url.hostname === "localhost";
  if (url.origin !== publicOrigin || (!secure && !local)) {
    throw new Error("Expected canonical HTTPS or localhost origin");
  }
  if (secret.length < 32) throw new Error("MILK_SECRET must be at least 32 characters");
  return {
    baseURL: publicOrigin,
    trustedOrigins: [publicOrigin],
    secret,
    logger: { disabled: true },
    emailAndPassword: { enabled: true, disableSignUp: true },
    advanced: {
      useSecureCookies: secure,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure },
    },
  } satisfies BetterAuthOptions;
}

// Use the caller's transaction for both password and Google sign-in. Only
// MetadataStore controls BEGIN, COMMIT, ROLLBACK and the connection lifetime.
export function sessionDatabase(client: PoolClient) {
  const dialect = new PostgresDialect({
    pool: {
      options: {},
      async connect() {
        return { query: client.query.bind(client), release() {} };
      },
      async end() {},
    },
  });
  return { dialect, type: "postgres", transaction: false } as const;
}

// Expired cookies never come back, so sign-in is the time to drop their rows.
export async function dropExpiredSessions(client: PoolClient, userId: string) {
  await client.query('DELETE FROM public."session" WHERE "userId" = $1 AND "expiresAt" <= now()', [userId]);
}
