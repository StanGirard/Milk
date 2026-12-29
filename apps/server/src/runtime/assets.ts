import { hkdfSync } from "node:crypto";
import type { Hono } from "hono";
import { EncryptJWT, jwtDecrypt } from "jose";
import type { Pool } from "pg";
import { z } from "zod";
import { SlugSchema } from "../../../../packages/core/src/index.js";
import { fail, selectRevision, type Scope } from "./access.js";
import { selectPublic, type PublicScope } from "./public.js";
import { representations, respond, variant } from "./representations.js";
import { mime, opaqueResource } from "./static.js";

const claims = z.object({
  organizationId: z.string().default("default"), guestSession: z.uuid().optional(), publicShare: z.uuid().optional(),
  slug: SlugSchema, appId: z.string(), actorId: z.string(), revisionId: z.string(),
  version: z.int().nonnegative(), environment: z.enum(["preview", "production"]),
  exp: z.int(),
});

export function policy(origin: string, root: string) {
  return [
    "sandbox allow-scripts", "default-src 'none'", "base-uri 'none'",
    "form-action 'none'", "worker-src 'none'", "frame-ancestors " + origin,
    "script-src 'unsafe-inline' " + root + " " + origin + "/sdk.js",
    "style-src 'unsafe-inline' " + root, "img-src data: " + root,
    "font-src data: " + root, "media-src " + root, "connect-src " + root,
  ].join("; ");
}

export function registerAssets(app: Hono, pool: Pool, origin: string, secret: string) {
  if (secret.length < 32) throw new Error("Runtime requires a strong server secret");
  const key = new Uint8Array(hkdfSync("sha256", secret, origin, "milk/runtime/assets/v1", 32));
  const files = representations(16 * 1024 ** 2);
  const header = { alg: "dir", enc: "A256GCM" };

  app.get("/_milk/:token/*", async c => {
    c.header("Cache-Control", "private, no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Cross-Origin-Opener-Policy", "same-origin");
    c.header("Content-Security-Policy", "sandbox; default-src 'none'");
    if (c.req.header("Service-Worker") || c.req.header("Sec-Fetch-Dest") === "serviceworker") fail(403);

    const token = c.req.param("token");
    const prefix = "/_milk/" + token + "/";
    const pathname = new URL(c.req.url).pathname;
    if (!/^[\w.-]+$/.test(token) || !pathname.startsWith(prefix)) fail(404);
    let path, grant;
    try {
      path = decodeURIComponent(pathname.slice(prefix.length));
      const { payload } = await jwtDecrypt(token, key, {
        keyManagementAlgorithms: [header.alg], contentEncryptionAlgorithms: [header.enc],
        audience: origin,
      });
      grant = claims.parse(payload);
    } catch {
      fail(404);
    }
    if (/[\\:\x00-\x1f]/.test(path) || path.split("/").some(part => !part || part.startsWith("."))) fail(404);
    const type = mime(path);
    if (!type) fail(404);
    const { slug, actorId, revisionId } = grant;
    // Even on a hit, re-check current membership, guest revocation, app,
    // revision and version in PostgreSQL. Skip only the large JSONB lookup.
    const format = variant(c, type);
    const fileKey = JSON.stringify([grant.appId, revisionId, path, format]);
    const cached = files.get(fileKey);
    const { scope, version, asset } = grant.publicShare
      ? await selectPublic(pool, slug, { shareId: grant.publicShare, version: grant.version, revisionId }, cached ? null : path)
      : await selectRevision(pool, slug, actorId, grant.organizationId, revisionId, cached ? null : path, grant.guestSession);
    if (version !== grant.version || scope.appId !== grant.appId ||
        scope.environment !== grant.environment || (!cached && asset === null)) fail(404);

    opaqueResource(c);
    c.header("Content-Security-Policy", policy(origin, origin + prefix));
    c.header("Content-Type", type);
    return respond(c, cached ?? await files.prepare(fileKey, Buffer.from(asset!, "base64"), format));
  });

  return async (slug: string, scope: Scope | PublicScope, version: number) => {
    const token = await new EncryptJWT({ ...scope, slug, version })
      .setProtectedHeader(header).setAudience(origin).setExpirationTime("5m").encrypt(key);
    return origin + "/_milk/" + token + "/index.html";
  };
}
