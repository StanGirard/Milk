import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import {
  identifier, PortResponseSchema, routes, type Actor, type ConnectionCall,
  type DbQuery, type Manifest, type PortRequest,
} from "../../../../packages/core/src/index.js";
import { checkPlayer, fail, selectRevision, type Scope } from "./access.js";
import { registerAssets } from "./assets.js";
import { organization } from "./organization.js";
import { registerStatic } from "./static.js";

export type RuntimeDeps = {
  pool: Pool;
  publicOrigin: string;
  secret: string;
  requireActor(c: Context): Promise<Actor>;
  query(input: Scope & { query: DbQuery }): Promise<Record<string, unknown>[]>;
  connections: { call(input: Scope & { call: ConnectionCall }): Promise<unknown> };
};

async function body(c: Context, origin: string) {
  const caller = c.req.header("Origin");
  const cli = caller === undefined && !c.req.header("Cookie") && /^Bearer /i.test(c.req.header("Authorization") ?? "");
  if (!cli && caller !== origin) fail(403);
  if (!/^application\/json(?:\s*;|$)/i.test(c.req.header("Content-Type") ?? "")) fail(400);
  try {
    return await c.req.json<unknown>();
  } catch {
    fail(400);
  }
}

// Only explicitly status-bearing service errors have public machine codes.
// Never forward upstream text, SQL diagnostics, stacks or response bodies.
function serviceFailure(error: unknown) {
  if (error instanceof Error && "status" in error && "code" in error &&
      typeof error.code === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.code)) {
    const statuses = [400, 401, 403, 404, 409, 413, 422, 429, 502, 503, 504] as const;
    const status = statuses.find(value => error.status === value);
    if (status) return { status, error: { code: error.code, message: "Opération impossible." } };
  }
  return { status: 503 as const, error: { code: "UNAVAILABLE", message: "Service indisponible." } };
}

async function dispatch(deps: RuntimeDeps, actor: Actor, scope: Scope, manifest: Manifest, request: PortRequest) {
  const denied = { error: { code: "FORBIDDEN", message: "Opération non autorisée." } };
  switch (request.op) {
    case "auth.user":
      return { data: { id: actor.id, name: actor.name, email: actor.email } };
    case "db.query":
      if (!manifest.services?.database) return denied;
      return { data: await deps.query({ ...scope, query: request.args }) };
    case "connections.call": {
      const { alias, tool } = request.args;
      const entries = manifest.connections;
      if (!entries || !Object.hasOwn(entries, alias) || !entries[alias].allow.includes(tool)) return denied;
      return { data: await deps.connections.call({ ...scope, call: request.args }) };
    }
  }
}

export function registerRuntime(app: Hono, deps: RuntimeDeps) {
  const origin = new URL(deps.publicOrigin).origin;
  const frameURL = registerAssets(app, deps.pool, origin, deps.secret);
  registerStatic(app);
  app.post(routes.frame.path, async c => {
    c.header("Cache-Control", "private, no-store");
    const actor = await deps.requireActor(c);
    const parsed = routes.frame.input.safeParse(await body(c, origin));
    if (!parsed.success) fail(400);
    const slug = c.req.param("slug");
    const selected = await selectRevision(deps.pool, slug, actor.id, organization(c), parsed.data.revisionId);
    checkPlayer(c, selected);
    return c.json({ url: await frameURL(slug, selected.scope, selected.version) });
  });

  app.post(routes.runtime.path, async c => {
    c.header("Cache-Control", "private, no-store");
    const actor = await deps.requireActor(c);
    const parsed = routes.runtime.input.safeParse(await body(c, origin));
    if (!parsed.success) fail(400);
    const { request, revisionId } = parsed.data;
    const selected = await selectRevision(deps.pool, c.req.param("slug"), actor.id, organization(c), revisionId);
    checkPlayer(c, selected);
    const { id } = request;
    try {
      const result = await dispatch(deps, actor, selected.scope, selected.manifest, request);
      if ("error" in result) return c.json({ id, ok: false, error: result.error });
      const response = PortResponseSchema.parse({ id, ok: true, data: result.data });
      return c.json(response);
    } catch (error) {
      return c.json({ id, ok: false, error: serviceFailure(error).error });
    }
  });

  app.get(routes.data.path, async c => {
    c.header("Cache-Control", "private, no-store");
    const actor = await deps.requireActor(c);
    const table = identifier.safeParse(c.req.param("table"));
    if (!table.success) fail(400);
    const { role, scope, manifest } = await selectRevision(deps.pool, c.req.param("slug"), actor.id, organization(c), null);
    if (role === "viewer" || !manifest.services?.database) fail(403);
    try {
      const rows = await deps.query({ ...scope, query: { action: "select", table: table.data } });
      return c.json(routes.data.output.parse({ rows }));
    } catch (error) {
      const failure = serviceFailure(error);
      return c.json({ error: failure.error }, failure.status);
    }
  });
}
