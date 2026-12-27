import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import type { Pool } from "pg";
import { MAX_DEPLOY_BYTES, routes } from "../../../../packages/core/src/index.js";
import { registerAuth } from "../auth/index.js";
import { registerConnections } from "../connections/index.js";
import { provisionDatabase, type DataService } from "../data/index.js";
import { registerPublisher } from "../publisher/index.js";
import { registerRuntime } from "../runtime/index.js";
import type { Config } from "./config.js";

function failure(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, {
    status, headers: { "Cache-Control": "no-store" },
  });
}

const tooLarge = () => failure(413, "TOO_LARGE", "Request exceeds byte limit");
const controlLimit = bodyLimit({ maxSize: 64 * 1024, onError: tooLarge });
// A query can contain both values and filters, each up to 10 MiB.
const runtimeLimit = bodyLimit({ maxSize: 21 * 1024 * 1024, onError: tooLarge });

export function compose(config: Config, pool: Pool, data: DataService) {
  const { publicOrigin, secret, bootstrapToken, crispyUrl } = config;
  const host = new URL(publicOrigin).host;
  const app = new Hono();
  app.onError(error => {
    if (error instanceof HTTPException && error.res) return error.getResponse();
    return failure(500, "INTERNAL_ERROR", "Internal server error");
  });
  app.notFound(() => failure(404, "NOT_FOUND", "Resource not found"));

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
    if (c.req.header("Host")?.toLowerCase() !== host) {
      return failure(421, "INVALID_HOST", "Unexpected host");
    }
    await next();
    if (c.req.path.startsWith("/api/")) {
      c.header("Cache-Control", "private, no-store");
      c.header("Cross-Origin-Resource-Policy", "same-origin");
    }
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    if (!c.req.path.startsWith("/_milk/")) {
      c.header("Content-Security-Policy", "default-src 'self'; base-uri 'none'; object-src 'none'; " +
        "frame-ancestors 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:");
    }
  });

  app.use("/api/*", async (c, next) => {
    const origin = c.req.header("Origin");
    const cli = c.req.header("Authorization") !== undefined;
    const read = ["GET", "HEAD"].includes(c.req.method);
    if (cli ? origin !== undefined || c.req.header("Cookie") !== undefined :
      (!read || origin !== undefined) && origin !== publicOrigin) {
      return failure(403, "FORBIDDEN", "Access denied");
    }
    // Publisher counts actual bytes while decoding the stream. Do not buffer
    // an unauthenticated chunked upload before its actor check.
    if (c.req.path === routes.deploy.path) {
      if (Number(c.req.header("Content-Length")) > MAX_DEPLOY_BYTES) return tooLarge();
      return next();
    }
    return c.req.path.endsWith("/runtime") ? runtimeLimit(c, next) : controlLimit(c, next);
  });

  const { requireActor, requireAdmin } = registerAuth(app, { pool, publicOrigin, secret, bootstrapToken });
  const connections = registerConnections(app, { pool, secret, requireActor, requireAdmin, crispyUrl });
  registerPublisher(app, { pool, publicOrigin, requireActor, requireAdmin, provisionDatabase });
  registerRuntime(app, { pool, publicOrigin, secret, requireActor, query: data.query, connections });
  return app;
}
