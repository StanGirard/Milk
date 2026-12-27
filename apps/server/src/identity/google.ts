import { createHash } from "node:crypto";
import type { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { SlugSchema } from "../../../../packages/core/src/index.js";
import { digest, issue } from "../auth/credentials.js";
import { attemptLimit, body, fail } from "../auth/http.js";
import type { IdentityOptions } from "./index.js";
import { signIn } from "./session.js";

const callback = "/api/auth/callback/google";
const randomValue = z.string().regex(/^[\w-]{43}$/);
const destination = z.string().refine(path => path === "/" || path === "/join" ||
  (path.startsWith("/apps/") && SlugSchema.safeParse(path.slice(6).replace(/\/$/, "")).success));
const start = z.strictObject({
  returnTo: destination.default("/"),
  invitation: randomValue.optional(),
}).refine(value => !value.invitation || value.returnTo === "/join");
const flow = z.strictObject({
  returnTo: destination, verifier: randomValue, nonce: randomValue,
  invitationHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});
const profile = z.object({
  sub: z.string().min(1).max(255), email: z.email().max(254), email_verified: z.literal(true),
  name: z.string().max(256).optional(),
});

export function registerGoogle(app: Hono, options: IdentityOptions) {
  const { pool, publicOrigin } = options;
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const secret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const signup = process.env.MILK_SIGNUP_ENABLED === "true";
  const redirect = publicOrigin + callback;
  const secure = publicOrigin.startsWith("https:");
  const cookie = secure ? "__Host-milk-google" : "milk-google";
  const attributes = { path: "/", httpOnly: true, secure, sameSite: "Lax" } as const;
  const keys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
  const limit = attemptLimit();

  app.post("/api/auth/google", async c => {
    c.header("Cache-Control", "no-store");
    if (c.req.header("Origin") !== publicOrigin || c.req.header("Authorization") !== undefined) fail(403);
    if (!clientId || !secret) fail(503);
    const { returnTo, invitation } = await body(c, start);
    const invitationHash = invitation && digest(invitation);
    const state = issue();
    const binding = issue();
    const nonce = issue();
    const verifier = issue();
    limit(state);
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      client_id: clientId, redirect_uri: redirect, response_type: "code", scope: "openid email profile",
      state, nonce, code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    }).toString();
    await pool.query(`
      WITH expired AS (DELETE FROM public.verification
        WHERE identifier = 'milk-google' AND "expiresAt" <= now())
      INSERT INTO public.verification (id, identifier, value, "expiresAt")
      VALUES ($1, 'milk-google', $2, now() + interval '10 minutes')`,
      [digest(state + binding), JSON.stringify({ verifier, nonce, returnTo, invitationHash })]).catch(() => fail(503));
    setCookie(c, cookie, binding, { ...attributes, maxAge: 600 });
    return c.json({ url: url.href });
  });

  app.get(callback, async c => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    const denied = () => c.redirect("/login?error=google");
    if (!clientId || !secret || c.req.method !== "GET" || c.req.header("Authorization") !== undefined) {
      return denied();
    }
    try {
      const query = new URL(c.req.url).searchParams;
      const state = randomValue.parse(query.get("state"));
      const binding = randomValue.parse(getCookie(c, cookie));
      if (query.getAll("state").length !== 1) return denied();
      const { rows } = await pool.query<{ value: string }>(`
        DELETE FROM public.verification WHERE id = $1 AND identifier = 'milk-google'
          AND "expiresAt" > clock_timestamp() RETURNING value`, [digest(state + binding)]);
      if (!rows.length) return denied();
      setCookie(c, cookie, "", { ...attributes, maxAge: 0 });
      const { verifier, nonce, returnTo, invitationHash } = flow.parse(JSON.parse(rows[0].value));
      if (query.has("error") || query.getAll("code").length !== 1) return denied();
      const code = z.string().min(1).max(4096).parse(query.get("code"));
      const response = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
        body: new URLSearchParams({
          code, client_id: clientId, client_secret: secret, redirect_uri: redirect,
          grant_type: "authorization_code", code_verifier: verifier,
        }),
      });
      if (!response.ok) return denied();
      const { id_token } = z.object({ id_token: z.string() }).parse(await response.json());
      const { payload } = await jwtVerify(id_token, keys, {
        issuer: ["https://accounts.google.com", "accounts.google.com"],
        audience: clientId, algorithms: ["RS256"], maxTokenAge: "1h", requiredClaims: ["exp"],
      });
      if (payload.nonce !== nonce || payload.aud !== clientId ||
        (payload.azp !== undefined && payload.azp !== clientId)) return denied();
      const { cookies, joined } = await signIn(options, profile.parse(payload), signup, invitationHash);
      for (const value of cookies) c.header("Set-Cookie", value, { append: true });
      return c.redirect(joined ? "/" : returnTo);
    } catch {
      return denied();
    }
  });
}
