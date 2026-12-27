import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import type { Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { PostgresDialect } from "kysely";
import type { Pool, PoolClient } from "pg";
import { MetadataStore } from "../base/index.js";
import {
  routes, type Actor, type Input, type WorkspaceMember,
} from "../../../../packages/core/src/index.js";
import { activeMember, listMembers, lookupRole, selectedOrganization, setMember, share, type Membership } from "./access.js";
import { bearerHash, digest, enroll, issue, type Enrollment } from "./credentials.js";
import { attemptLimit, body, fail, param } from "./http.js";
import { registerOrganizations } from "./organizations.js";

declare module "hono" {
  interface ContextVariableMap {
    milkOrganizationId: string;
    milkSessionId: string;
  }
}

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
  const limitRegister = attemptLimit();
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
    let member;
    if (auth !== undefined) {
      const origin = c.req.header("Origin");
      if (c.req.header("Cookie") !== undefined || (origin !== undefined && origin !== publicOrigin)) fail(403);
      member = await activeMember(pool, { tokenHash: bearerHash(auth) }) ?? fail(401);
    } else {
      browser(c);
      const session = await readSession(c);
      if (!session) return null;
      const sessionId = session.session.id;
      member = await activeMember(pool, { sessionId });
      if (!member || member.id !== session.user.id) return null;
      c.set("milkSessionId", sessionId);
    }
    const expected = c.req.header("X-Milk-Organization");
    if (expected !== undefined && expected !== member.organizationId) fail(403);
    c.set("milkOrganizationId", member.organizationId);
    return member;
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

  async function pinSession(client: PoolClient, token: string | null, organization: string) {
    const pinned = await client.query('UPDATE public."session" SET organization_id = $1 WHERE token = $2',
      [organization, token]);
    if (!pinned.rowCount) fail(503);
  }

  async function signIn(c: Context, input: Input<"login"> | Enrollment) {
    const email = input.email.toLowerCase();
    const { headers, member } = await store.transaction(async client => {
      if ("name" in input) await enroll(client, bootstrapToken, input);
      // Serialize login with password rotation and membership revocation.
      const membership = await client.query<Membership>(`
        SELECT u.id, u.name, u.email, m.is_admin AS "isAdmin", m.disabled, m.organization_id AS "organizationId"
          FROM milk.workspace_members m JOIN public."user" u ON u.id = m.user_id
         WHERE u.email = $1 AND NOT m.disabled ORDER BY m.created_at, m.organization_id
         LIMIT 1 FOR SHARE OF m, u`, [email]);
      const { headers, response } = await transactionalApi(client).signInEmail({
        body: { email, password: input.password },
        headers: new Headers({ origin: publicOrigin }),
        returnHeaders: true,
      });
      const member = membership.rows[0];
      if (!member || response.user.id !== member.id) fail(401);
      await pinSession(client, response.token, member.organizationId);
      return { headers, member };
    }).catch(error => {
      if (error instanceof HTTPException) throw error;
      fail(error instanceof APIError && error.statusCode < 500 ? 401 : 503);
    });
    cookies(c, headers);
    c.header("Cache-Control", "no-store");
    return c.json({ user: actor(member), isAdmin: member.isAdmin });
  }

  function register(app: Hono) {
    registerOrganizations(app, store, async c => {
      browser(c);
      return requireActor(c);
    });
    app.post(routes.register.path, async c => {
      browser(c);
      if (process.env.MILK_SIGNUP_ENABLED !== "true") fail(403);
      const input = await body(c, routes.register.input);
      limitRegister(input.email);
      return signIn(c, input);
    });
    app.get(routes.context.path, async c => {
      const member = await required(c);
      const { rows } = await pool.query<{ name: string }>(
        "SELECT name FROM milk.organizations WHERE id = $1", [member.organizationId]);
      if (!rows.length) fail(403);
      return c.json({ user: actor(member), organization: {
        id: member.organizationId, name: rows[0].name, isAdmin: member.isAdmin,
      } });
    });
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
      return signIn(c, input);
    });
    app.post(routes.changePassword.path, async c => {
      browser(c);
      const user = await requireActor(c);
      const input = await body(c, routes.changePassword.input);
      limitPassword(user.id);
      const headers = await store.transaction(async client => {
        const member = await client.query(`SELECT m.user_id FROM milk.workspace_members m
          JOIN public."user" u ON u.id = m.user_id JOIN public."session" s ON s."userId" = u.id
          WHERE m.user_id = $1 AND NOT m.disabled AND m.organization_id = $2
            AND s.id = $3 AND ${selectedOrganization} = $2 FOR UPDATE OF u, m, s`,
          [user.id, c.get("milkOrganizationId"), c.get("milkSessionId")]);
        if (!member.rows.length) return null;
        const result = await transactionalApi(client).changePassword({
          headers: c.req.raw.headers,
          body: { ...input, revokeOtherSessions: true },
          returnHeaders: true,
        });
        await pinSession(client, result.response.token, c.get("milkOrganizationId"));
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
        INSERT INTO milk.invites(token_hash, email, created_by, organization_id, expires_at)
        SELECT $1, $2, user_id, organization_id, now() + interval '24 hours'
          FROM milk.workspace_members WHERE user_id = $3 AND organization_id = $4
           AND is_admin AND NOT disabled FOR SHARE
        RETURNING expires_at AS "expiresAt"`,
        [digest(token), email?.toLowerCase(), admin.id, c.get("milkOrganizationId")]);
      if (!rows.length) fail(403);
      return c.json({ token, expiresAt: rows[0].expiresAt });
    });
    app.get(routes.members.path, async c => {
      return c.json({ members: await listMembers(pool, await required(c)) });
    });
    app.patch(routes.setMember.path, async c => {
      const admin = await requireAdmin(c);
      const input = await body(c, routes.setMember.input);
      await setMember(pool, c.get("milkOrganizationId"), admin.id, param(c, "userId"), input);
      return c.json({ ok: true });
    });

    app.get(routes.tokens.path, async c => {
      browser(c);
      const user = await requireActor(c);
      const { rows } = await pool.query(`
        SELECT id, name, created_at AS "createdAt", expires_at AS "expiresAt"
          FROM milk.cli_tokens WHERE user_id = $1 AND organization_id = $2 AND revoked_at IS NULL
           AND expires_at > now() ORDER BY created_at DESC`, [user.id, c.get("milkOrganizationId")]);
      return c.json({ tokens: rows });
    });
    app.post(routes.mintToken.path, async c => {
      browser(c);
      c.header("Cache-Control", "no-store");
      const user = await requireActor(c);
      const { name } = await body(c, routes.mintToken.input);
      const token = issue();
      const { rows } = await pool.query(`
        INSERT INTO milk.cli_tokens(user_id, name, token_hash, organization_id, expires_at)
        SELECT m.user_id, $2, $3, m.organization_id, now() + interval '30 days' FROM milk.workspace_members m
          JOIN public."session" s ON s."userId" = m.user_id
         WHERE m.user_id = $1 AND NOT m.disabled AND s.id = $4 AND s."expiresAt" > now()
           AND m.organization_id = $5 AND ${selectedOrganization} = $5 FOR SHARE OF m, s
        RETURNING id, expires_at AS "expiresAt"`,
        [user.id, name, digest(token), c.get("milkSessionId"), c.get("milkOrganizationId")]);
      if (!rows.length) fail(401);
      return c.json({ token, ...rows[0] });
    });
    app.delete(routes.revokeToken.path, async c => {
      browser(c);
      const user = await requireActor(c);
      await body(c, routes.revokeToken.input);
      const result = await pool.query(`
        UPDATE milk.cli_tokens SET revoked_at = now()
         WHERE user_id = $1 AND id = $2 AND organization_id = $3 AND revoked_at IS NULL`,
        [user.id, param(c, "tokenId"), c.get("milkOrganizationId")]);
      if (!result.rowCount) fail(404);
      return c.json({ ok: true });
    });

    app.put(routes.grant.path, async c => {
      const user = await requireActor(c);
      const { role } = await body(c, routes.grant.input);
      await share(pool, c.get("milkOrganizationId"), user.id, param(c, "slug"), param(c, "userId"), role);
      return c.json({ ok: true });
    });
    app.delete(routes.remove.path, async c => {
      const user = await requireActor(c);
      await body(c, routes.remove.input);
      await share(pool, c.get("milkOrganizationId"), user.id, param(c, "slug"), param(c, "userId"), null);
      return c.json({ ok: true });
    });
  }

  const roleFor = (slug: string, userId: string, organization?: string) =>
    lookupRole(pool, slug, userId, organization);
  return { register, requireActor, requireAdmin, roleFor };
}

export function registerAuth(app: Hono, options: AuthOptions) {
  const auth = createAuth(options);
  auth.register(app);
  return auth;
}
