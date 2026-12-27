import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import type { Context, Hono } from "hono";
import { PostgresDialect } from "kysely";
import type { Pool, PoolClient } from "pg";
import { MetadataStore } from "../base/index.js";
import {
  routes, type Actor, type Input, type WorkspaceMember,
} from "../../../../packages/core/src/index.js";
import { activeMember, listMembers, lookupRole, setMember, share } from "./access.js";
import { bearerSubject, digest, enroll, issue } from "./credentials.js";
import { attemptLimit, body, fail, param } from "./http.js";

export interface AuthOptions {
  pool: Pool;
  publicOrigin: string;
  secret: string;
  bootstrapToken?: string;
}

function actor({ id, name, email }: WorkspaceMember): Actor {
  return { id, name, email };
}

function cookies(c: Context, headers: Headers) {
  for (const cookie of headers.getSetCookie()) c.header("Set-Cookie", cookie, { append: true });
}

export function createAuth({ pool, publicOrigin, secret, bootstrapToken }: AuthOptions) {
  const url = new URL(publicOrigin);
  const secure = url.protocol === "https:";
  const local = url.protocol === "http:" && url.hostname === "localhost";
  if (url.origin !== publicOrigin || (!secure && !local)) {
    throw new Error("Expected canonical HTTPS or localhost origin");
  }
  if (secret.length < 32) throw new Error("MILK_SECRET must be at least 32 characters");
  const store = new MetadataStore(pool);
  const settings = {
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
  const { api } = betterAuth({ ...settings, database: pool });

  // Bind Better Auth to the outer transaction so credentials, sessions and
  // CLI revocation commit together. The caller owns BEGIN and COMMIT.
  function transactionalApi(client: PoolClient) {
    const dialect = new PostgresDialect({
      pool: {
        options: {},
        async connect() {
          return { query: client.query.bind(client), release() {} };
        },
        async end() {},
      },
    });
    return betterAuth({ ...settings, database: { dialect, type: "postgres", transaction: false } }).api;
  }

  const limitPassword = attemptLimit();
  const limitLogin = attemptLimit();
  const limitJoin = attemptLimit();

  function browser(c: Context) {
    if (c.req.header("Authorization") !== undefined) fail(403);
    if (!["GET", "HEAD"].includes(c.req.method) && c.req.header("Origin") !== publicOrigin) fail(403);
  }

  function readSession(c: Context) {
    return api.getSession({
      headers: c.req.raw.headers, query: { disableCookieCache: true, disableRefresh: true },
    });
  }

  async function current(c: Context) {
    c.header("Cache-Control", "no-store");
    const auth = c.req.header("Authorization");
    if (auth !== undefined) {
      const origin = c.req.header("Origin");
      if (c.req.header("Cookie") !== undefined || (origin !== undefined && origin !== publicOrigin)) fail(403);
      const id = await bearerSubject(pool, auth);
      return await activeMember(pool, id) ?? fail(401);
    }
    browser(c);
    const session = await readSession(c);
    return session ? activeMember(pool, session.user.id) : null;
  }

  async function required(c: Context) {
    return await current(c) ?? fail(401);
  }

  async function requireActor(c: Context) {
    return actor(await required(c));
  }

  async function requireAdmin(c: Context) {
    const member = await required(c);
    if (!member.isAdmin) fail(403);
    return actor(member);
  }

  async function signIn(c: Context, { email, password }: Input<"login">) {
    const { headers, response } = await store.transaction(async client => {
      // A login with the old password must finish before session rotation.
      await client.query(`SELECT m.user_id FROM milk.workspace_members m JOIN public."user" u ON u.id = m.user_id
        WHERE u.email = $1 FOR SHARE OF m`, [email.toLowerCase()]);
      return transactionalApi(client).signInEmail({
        body: { email: email.toLowerCase(), password },
        headers: new Headers({ origin: publicOrigin }),
        returnHeaders: true,
      });
    }).catch(error => fail(error instanceof APIError && error.statusCode < 500 ? 401 : 503));
    const member = await activeMember(pool, response.user.id);
    if (!member) {
      await pool.query('DELETE FROM public."session" WHERE token = $1', [response.token]);
      fail(401);
    }
    cookies(c, headers);
    c.header("Cache-Control", "no-store");
    return c.json({ user: actor(member), isAdmin: member.isAdmin });
  }

  function register(app: Hono) {
    app.get(routes.me.path, async c => {
      const member = await current(c);
      return c.json({ user: member ? actor(member) : null, isAdmin: member?.isAdmin ?? false });
    });
    app.post(routes.login.path, async c => {
      browser(c);
      const input = await body(c, routes.login.input);
      limitLogin(input.email);
      return signIn(c, input);
    });
    app.post(routes.join.path, async c => {
      browser(c);
      const input = await body(c, routes.join.input);
      limitJoin(input.email);
      await enroll(pool, bootstrapToken, input);
      return signIn(c, input);
    });
    app.post(routes.changePassword.path, async c => {
      browser(c);
      const user = await requireActor(c);
      const input = await body(c, routes.changePassword.input);
      limitPassword(user.id);
      const headers = await store.transaction(async client => {
        const member = await client.query(`SELECT user_id FROM milk.workspace_members
          WHERE user_id = $1 AND NOT disabled FOR UPDATE`, [user.id]);
        if (!member.rows.length) return null;
        const result = await transactionalApi(client).changePassword({
          headers: c.req.raw.headers,
          body: { ...input, revokeOtherSessions: true },
          returnHeaders: true,
        });
        await client.query(`UPDATE milk.cli_tokens SET revoked_at = now()
          WHERE user_id = $1 AND revoked_at IS NULL`, [user.id]);
        return result.headers;
      }).catch(error => {
        if (error instanceof APIError) {
          if (error.body?.code === "INVALID_PASSWORD") fail(400, "invalid_current_password");
          if (error.statusCode === 401) fail(401);
        }
        fail(503);
      });
      if (!headers) fail(401);
      cookies(c, headers);
      return c.json({ ok: true });
    });
    app.post(routes.logout.path, async c => {
      browser(c);
      await body(c, routes.logout.input);
      const result = await api.signOut({ headers: c.req.raw.headers, returnHeaders: true });
      cookies(c, result.headers);
      c.header("Cache-Control", "no-store");
      return c.json({ ok: true });
    });

    app.post(routes.invite.path, async c => {
      const admin = await requireAdmin(c);
      const { email } = await body(c, routes.invite.input);
      const token = issue();
      const { rows } = await pool.query(`
        INSERT INTO milk.invites(token_hash, email, created_by, expires_at)
        VALUES ($1, $2, $3, now() + interval '24 hours') RETURNING expires_at AS "expiresAt"`,
        [digest(token), email?.toLowerCase(), admin.id]);
      return c.json({ token, expiresAt: rows[0].expiresAt });
    });
    app.get(routes.members.path, async c => {
      return c.json({ members: await listMembers(pool, await required(c)) });
    });
    app.patch(routes.setMember.path, async c => {
      const admin = await requireAdmin(c);
      await setMember(pool, admin.id, param(c, "userId"), await body(c, routes.setMember.input));
      return c.json({ ok: true });
    });

    app.get(routes.tokens.path, async c => {
      browser(c);
      const user = await requireActor(c);
      const { rows } = await pool.query(`
        SELECT id, name, created_at AS "createdAt", expires_at AS "expiresAt"
          FROM milk.cli_tokens WHERE user_id = $1 AND revoked_at IS NULL
           AND expires_at > now() ORDER BY created_at DESC`, [user.id]);
      return c.json({ tokens: rows });
    });
    app.post(routes.mintToken.path, async c => {
      browser(c);
      c.header("Cache-Control", "no-store");
      const session = await readSession(c) ?? fail(401);
      const { name } = await body(c, routes.mintToken.input);
      const token = issue();
      const { rows } = await pool.query(`
        INSERT INTO milk.cli_tokens(user_id, name, token_hash, expires_at)
        SELECT m.user_id, $2, $3, now() + interval '30 days' FROM milk.workspace_members m
          JOIN public."session" s ON s."userId" = m.user_id
         WHERE m.user_id = $1 AND NOT m.disabled AND s.id = $4 AND s."expiresAt" > now() FOR SHARE
        RETURNING id, expires_at AS "expiresAt"`, [session.user.id, name, digest(token), session.session.id]);
      if (!rows.length) fail(401);
      return c.json({ token, ...rows[0] });
    });
    app.delete(routes.revokeToken.path, async c => {
      browser(c);
      const user = await requireActor(c);
      await body(c, routes.revokeToken.input);
      const result = await pool.query(`
        UPDATE milk.cli_tokens SET revoked_at = now()
         WHERE user_id = $1 AND id = $2 AND revoked_at IS NULL`, [user.id, param(c, "tokenId")]);
      if (!result.rowCount) fail(404);
      return c.json({ ok: true });
    });

    app.put(routes.grant.path, async c => {
      const user = await requireActor(c);
      const { role } = await body(c, routes.grant.input);
      await share(pool, user.id, param(c, "slug"), param(c, "userId"), role);
      return c.json({ ok: true });
    });
    app.delete(routes.remove.path, async c => {
      const user = await requireActor(c);
      await body(c, routes.remove.input);
      await share(pool, user.id, param(c, "slug"), param(c, "userId"), null);
      return c.json({ ok: true });
    });
  }

  const roleFor = (slug: string, userId: string) => lookupRole(pool, slug, userId);
  return { register, requireActor, requireAdmin, roleFor };
}

export function registerAuth(app: Hono, options: AuthOptions) {
  const auth = createAuth(options);
  auth.register(app);
  return auth;
}
