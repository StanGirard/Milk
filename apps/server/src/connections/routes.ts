import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import { z } from "zod";
import { connectorId, routes, type Actor } from "../../../../packages/core/src/index.js";
import { organization } from "../runtime/organization.js";
import { ConnectionError, fail, safe } from "./errors.js";
import type { OpenClient } from "./mcp.js";
import { service } from "./service.js";
import { bearer } from "./vault.js";

export interface ConnectionOptions {
  pool: Pool;
  secret: string;
  crispyUrl?: string;
  requireActor: (c: Context) => Promise<Actor>;
  requireAdmin: (c: Context) => Promise<Actor>;
}

async function body<T>(c: Context, schema: z.ZodType<T>) {
  const text = await c.req.text();
  if (Buffer.byteLength(text) > 32768 || (text &&
    c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json")) {
    fail("INVALID_REQUEST");
  }
  try {
    return schema.parse(text ? JSON.parse(text) : {});
  } catch {
    fail("INVALID_REQUEST");
  }
}

function id(c: Context) {
  const result = connectorId.max(128).safeParse(c.req.param("connector"));
  return result.success ? result.data : fail("INVALID_REQUEST");
}

export function mount(app: Hono, options: ConnectionOptions, open: OpenClient) {
  const { pool, secret, requireActor, requireAdmin, crispyUrl } = options;
  const api = service(pool, secret, open, crispyUrl);
  function route(admin: boolean, work: (c: Context, org: string, actor: string) => Promise<unknown>) {
    return async (c: Context) => {
      c.header("Cache-Control", "no-store");
      const actor = await (admin ? requireAdmin : requireActor)(c);
      try {
        if (c.req.method !== "GET" && c.req.header("Authorization") !== undefined) fail("FORBIDDEN");
        return await safe(async () => c.json(await work(c, organization(c), actor.id)));
      } catch (error) {
        if (!(error instanceof ConnectionError)) throw error;
        const { code, message, status } = error;
        return c.json({ error: { code, message } }, status);
      }
    };
  }

  app.get(routes.catalog.path, route(false, async (_, org) => ({ connectors: await api.catalog(org) })));
  app.get(routes.connections.path, route(false, (_, org, actor) => api.bindings(org, actor)));
  app.put(routes.connect.path, route(false, async (c, org, actor) => {
    const input = await body(c, routes.connect.input.extend({
      credentials: z.strictObject({ token: bearer }),
    }));
    return api.connect(org, actor, id(c), input.credentials.token);
  }));
  app.delete(routes.disconnect.path, route(false, async (c, org, actor) => {
    await body(c, routes.disconnect.input);
    return api.disconnect(org, actor, id(c));
  }));
  app.post(routes.discover.path, route(true, async (c, org, actor) =>
    api.discover(org, actor, await body(c, routes.discover.input.extend({ token: bearer.optional() })))));
  app.post(routes.registerConnector.path, route(true, async (c, org, actor) =>
    api.register(org, actor, await body(c, routes.registerConnector.input.extend({
      token: bearer.optional(), id: connectorId.max(128), name: z.string().min(1).max(128).regex(/^[^\x00-\x1f]+$/),
    })))));
  return api.runtime;
}
