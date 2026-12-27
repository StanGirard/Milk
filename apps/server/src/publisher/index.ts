import type { Context, Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import { MAX_DEPLOY_BYTES, routes, type Actor } from "../../../../packages/core/src/index.js";
import { MetadataStore, type ProvisionDatabase } from "../base/index.js";
import { validateArchive } from "./archive.js";
import { fail } from "./errors.js";
import {
  access, audit, catalog, checkout, detail, favorite, inventory, liveCover, type ConnectionStatusReader,
} from "./catalog.js";
import { activate, deploy } from "./releases.js";

export type PublisherDependencies = {
  pool: Pool;
  publicOrigin: string;
  requireActor(c: Context): Promise<Actor>;
  requireAdmin(c: Context): Promise<Actor>;
  provisionDatabase: ProvisionDatabase;
  connectionStatus?: ConnectionStatusReader;
};

async function body(c: Context, limit = 16384): Promise<unknown> {
  if (c.req.header("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    fail(400, "INVALID_INPUT", "Expected JSON");
  }
  const reader = c.req.raw.body?.getReader();
  if (!reader) fail(400, "INVALID_INPUT", "Missing request body");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      limit -= value.byteLength;
      if (limit < 0) {
        await reader.cancel();
        break;
      }
      text += decoder.decode(value, { stream: true });
    }
    if (limit >= 0) return JSON.parse(text + decoder.decode());
  } catch {
    fail(400, "INVALID_INPUT", "Invalid JSON");
  }
  fail(400, "INVALID_INPUT", "Request exceeds byte limit");
}

function parameter(c: Context, name: string) {
  const value = c.req.param(name);
  if (!value || value.includes("\0")) fail(400, "INVALID_INPUT", "Invalid path parameter");
  return value;
}

export function registerPublisher(app: Hono, deps: PublisherDependencies) {
  const store = new MetadataStore(deps.pool);
  function run<T>(actor: string, work: (client: PoolClient) => Promise<T>, admin = false) {
    return store.transaction(async client => {
      const active = await client.query(`select from milk.workspace_members
        where user_id=$1 and not disabled and (not $2::boolean or is_admin) for share`, [actor, admin]);
      if (!active.rowCount) fail(403, "FORBIDDEN", "Active membership required");
      return work(client);
    });
  }

  app.get(routes.apps.path, async c => {
    const { id } = await deps.requireActor(c);
    return c.json(await run(id, client => catalog(client, id)));
  });
  app.get(routes.cover.path, async (c, next) => {
    // A grant or rollback can make a 404 valid again. Include Hono's error responses.
    await next();
    c.header("Cache-Control", "private, no-store");
  }, async c => {
    const { id } = await deps.requireActor(c);
    const slug = parameter(c, "slug");
    const revision = parameter(c, "revisionId");
    const image = await run(id, async client => liveCover(client, await access(client, id, slug), revision));
    return c.body(image.bytes, 200, {
      "Content-Type": image.mime,
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
  });
  app.get(routes.inventory.path, async c => {
    const { id } = await deps.requireAdmin(c);
    return c.json(await run(id, inventory, true));
  });
  for (const operation of ["detail", "checkout", "audit"] as const) {
    app.get(routes[operation].path, async c => {
      const { id } = await deps.requireActor(c);
      const slug = parameter(c, "slug");
      c.header("Cache-Control", "private, no-store");
      const data = await run(id, async client => {
        const scope = await access(client, id, slug);
        if (operation === "audit") return audit(client, scope);
        if (operation === "checkout") return checkout(client, scope);
        return detail(client, scope, id, deps.connectionStatus);
      });
      return c.json(data);
    });
  }
  app.put(routes.favorite.path, async c => {
    const { id } = await deps.requireActor(c);
    const parsed = routes.favorite.input.safeParse(await body(c));
    if (!parsed.success) fail(400, "INVALID_INPUT", "Expected favorite flag");
    const slug = parameter(c, "slug");
    return c.json(await run(id, async client =>
      favorite(client, await access(client, id, slug), id, parsed.data.favorite)));
  });
  app.post(routes.deploy.path, async c => {
    const { id } = await deps.requireActor(c);
    const archive = validateArchive(await body(c, MAX_DEPLOY_BYTES));
    return c.json(await run(id, client => deploy({ ...deps, actor: id, client }, archive)));
  });
  for (const action of ["promote", "rollback"] as const) {
    app.post(routes[action].path, async c => {
      const { id } = await deps.requireActor(c);
      const parsed = routes[action].input.safeParse(await body(c));
      if (!parsed.success) fail(400, "INVALID_INPUT", "Expected live version");
      const revision = parameter(c, "revisionId");
      return c.json(await run(id, client =>
        activate({ ...deps, actor: id, client }, action, revision, parsed.data.version)));
    });
  }
}
