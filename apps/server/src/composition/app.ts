import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import type { Pool } from "pg";
import { MAX_DEPLOY_BYTES, routes, SlugSchema } from "../../../../packages/core/src/index.js";
import { registerAuth } from "../auth/index.js";
import { ConnectionError, registerConnections } from "../connections/index.js";
import { DataError, provisionDatabase, type DataService } from "../data/index.js";
import { registerDomains } from "../domains/index.js";
import type { DomainResolver } from "../domains/dns.js";
import { registerIdentity } from "../identity/index.js";
import { registerMcp } from "../mcp/index.js";
import { registerPublisher } from "../publisher/index.js";
import type { ServiceContext } from "../services/common.js";
import { registerServices, simulatedApis } from "../services/index.js";
import { registerRuntime } from "../runtime/index.js";
import { mime, missingPage } from "../runtime/static.js";
import type { Config } from "./config.js";
import { settings } from "./options.js";

function failure(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, {
    status, headers: { "Cache-Control": "no-store" },
  });
}

const tooLarge = () => failure(413, "TOO_LARGE", "Request exceeds byte limit");
const controlLimit = bodyLimit({ maxSize: 64 * 1024, onError: tooLarge });
// A query can contain both values and filters, each up to 10 MiB.
const runtimeLimit = bodyLimit({ maxSize: 21 * 1024 * 1024, onError: tooLarge });

// The gallery build copies public files from examples/registry. Serve the
// packaged copy even if the deployment contains no example source directory.
function registerGallery(app: Hono) {
  app.get("/registry", c => c.redirect("/registry/", 308));
  app.get("/registry/*", async c => {
    const item = c.req.path.slice("/registry/".length) || "index.html";
    if (!/^(?:index\.html|LICENSE|gallery\.(?:js|css)|src\/[a-z0-9-]+\.(?:js|css))$/.test(item)) {
      return c.notFound();
    }
    const path = resolve("dist/web/registry", item);
    try {
      if (await realpath(path) !== path) return c.notFound();
      const bytes = await readFile(path);
      c.header("Content-Type", mime(item) ?? "text/plain; charset=utf-8");
      c.header("Cache-Control", "public, no-cache");
      return c.body(bytes);
    } catch {
      return c.notFound();
    }
  });
}

function portalPath(path: string) {
  const match = /^\/(?:apps|studio|acces)\/([^/]+)\/?$/.exec(path);
  return match ? SlugSchema.safeParse(match[1]).success :
    /^\/(?:login|register|members|tokens|connections|variables)\/?$/.test(path) || path === "/";
}

type PortalData = Pick<DataService, "query" | "ready"> & Partial<DataService>;
export function compose(config: Config, pool: Pool, data: PortalData, resolver?: DomainResolver,
  providers: Partial<Pick<ServiceContext, "resend" | "objects" | "createBucket" | "externalApi">> = {}) {
  const { publicOrigin, secret, bootstrapToken, crispyUrl } = config;
  const host = new URL(publicOrigin).host;
  const { options, previousHost, target, targets, appDomain } = settings(process.env, publicOrigin);
  const app = new Hono();
  app.onError(error => {
    if (error instanceof HTTPException && error.res) return error.getResponse();
    if (error instanceof ConnectionError || error instanceof DataError) {
      return failure(error.status, error.code, error.message);
    }
    return failure(500, "INTERNAL_ERROR", "Internal server error");
  });
  app.notFound(async c => await missingPage(c) ?? failure(404, "NOT_FOUND", "Resource not found"));

  // Infrastructure probes use an internal Host. Never serve user content here.
  app.get("/healthz", async c => {
    c.header("Cache-Control", "no-store");
    try {
      const probe = { text: "SELECT 1", query_timeout: 1500 };
      const [, ready] = await Promise.all([
        pool.query(probe), data.ready(),
      ]);
      if (ready) return c.json({ ready: true });
    } catch {
      // No database or process diagnostics in public probes.
    }
    return c.json({ ready: false }, 503);
  });

  app.use("*", async (c, next) => {
    const requested = c.req.header("Host")?.toLowerCase();
    if (requested !== host) {
      const origin = c.req.header("Origin");
      // Link expanders can check the app alias with HEAD before requesting
      // its HTML. The previous portal host retains its GET-only redirect.
      const inspect = c.req.method === "HEAD" && requested !== previousHost;
      if (requested && (c.req.method === "GET" || inspect) && !c.req.url.includes("?") &&
          c.req.header("Authorization") === undefined &&
          (origin === undefined || (requested === previousHost && origin === "https://" + previousHost))) {
        const path = new URL(c.req.url).pathname;
        let destination;
        if (requested === previousHost) {
          if (portalPath(path)) destination = path;
        } else if (path === "/") {
          const slug = await domainDestination(requested).catch(() => undefined);
          if (slug) destination = "/apps/" + slug;
        }
        if (destination) {
          // An explicit empty fragment prevents browsers inheriting e.g. #token.
          c.header("Cache-Control", "no-store");
          c.header("Referrer-Policy", "no-referrer");
          return c.redirect(publicOrigin + destination + "#", 302);
        }
      }
      return failure(421, "INVALID_HOST", "Unexpected host");
    }
    await next();
    if (c.req.path.startsWith("/api/")) {
      c.header("Cache-Control", "private, no-store");
      c.header("Cross-Origin-Resource-Policy", "same-origin");
    }
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    // Apps bring their own policy, whether real or shown on the front page.
    if (!/^\/(?:_milk|demo)\//.test(c.req.path)) {
      c.header("Content-Security-Policy", "default-src 'self'; base-uri 'none'; object-src 'none'; " +
        "frame-ancestors 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:");
    }
  });

  app.use("/api/*", async (c, next) => {
    const origin = c.req.header("Origin");
    const cli = c.req.header("Authorization") !== undefined;
    const read = ["GET", "HEAD"].includes(c.req.method);
    const mixed = cli && (origin !== undefined || c.req.header("Cookie") !== undefined);
    const wrongOrigin = !cli && (!read || origin !== undefined) && origin !== publicOrigin;
    const crossOrigin = ["cross-site", "same-site"].includes(c.req.header("Sec-Fetch-Site") ?? "");
    const googleNavigation = !cli && c.req.method === "GET" &&
      c.req.path === "/api/auth/callback/google" && new URL(c.req.url).pathname === c.req.path &&
      c.req.header("Sec-Fetch-Site") === "cross-site" &&
      c.req.header("Sec-Fetch-Mode") === "navigate" && c.req.header("Sec-Fetch-Dest") === "document";
    if (mixed || wrongOrigin || (crossOrigin && !googleNavigation)) {
      return failure(403, "FORBIDDEN", "Access denied");
    }
    // Publisher counts actual bytes while decoding the stream. Do not buffer
    // an unauthenticated chunked upload before its actor check.
    if (c.req.path === routes.deploy.path || /^\/api\/apps\/[^/]+\/edits$/.test(c.req.path)) {
      if (Number(c.req.header("Content-Length")) > MAX_DEPLOY_BYTES) return tooLarge();
      return next();
    }
    const limit = /^\/api\/apps\/[^/]+\/runtime$/.test(c.req.path) ? runtimeLimit : controlLimit;
    return limit(c, next);
  });

  const { requireActor, requireAdmin } = registerAuth(app, { pool, publicOrigin, secret, bootstrapToken });
  registerIdentity(app, { pool, publicOrigin, secret, requireActor, requireAdmin });
  app.get(routes.options.path, c => c.json(options));
  const domainDestination = registerDomains(app, {
    pool, requireActor, publicOrigin, previousHost, target, targets, appDomain, resolver,
  });
  const connections = registerConnections(app, { pool, secret, requireActor, requireAdmin, crispyUrl });
  registerPublisher(app, {
    pool, publicOrigin, requireActor, requireAdmin, provisionDatabase, connectionStatus: connections.status, mcp: connections.shared, simulatedApis,
    domainDestination,
  });
  registerMcp(app, { pool, publicOrigin, requireActor });
  registerGallery(app);
  const services = registerServices(app, { pool, publicOrigin, secret, requireActor, mcp: connections.shared, ...providers });
  registerRuntime(app, {
    pool, publicOrigin, secret, requireActor, signup: options.signup,
    query: data.query, watch: data.watch, connections, services,
  });
  return app;
}
