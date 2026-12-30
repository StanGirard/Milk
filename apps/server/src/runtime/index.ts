import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import {
  identifier, PortResponseSchema, routes, type Actor, type ConnectionCall,
  type DbQuery, type Manifest, type PortRequest,
} from "../../../../packages/core/src/index.js";
import { identity } from "../guests/session.js";
import { fail as authFailure, requireBrowser } from "../auth/http.js";
import type { DataService } from "../data/index.js";
import type { ServiceHandler } from "../services/index.js";
import { checkPlayer, fail, selectRevision, type Scope } from "./access.js";
import { registerAssets } from "./assets.js";
import { registerDemos } from "./demos.js";
import { organization } from "./organization.js";
import { recordProblem, registerProblems } from "./problems.js";
import { selectPublic, visitorCall } from "./public.js";
import { registerVisitorSessions, visitorKey } from "./visitor-session.js";
import { registerStatic } from "./static.js";

export type RuntimeDeps = {
  pool: Pool;
  publicOrigin: string;
  signup?: boolean;
  secret: string;
  requireActor(c: Context): Promise<Actor>;
  query(input: Scope & { query: DbQuery }): Promise<Record<string, unknown>[]>;
  services?: ServiceHandler;
  watch?: DataService["watch"];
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

async function dispatch(deps: RuntimeDeps, actor: Actor, scope: Scope, manifest: Manifest, request: PortRequest, signal: AbortSignal, version: number) {
  const denied = { error: { code: "FORBIDDEN", message: "Opération non autorisée." } };
  if (scope.guestSession && (request.op === "connections.call" || request.op === "email.send" || request.op === "api.call" || request.op === "apps.call")) return denied;
  switch (request.op) {
    case "auth.user":
      return { data: { id: actor.id, name: actor.name, email: actor.email } };
    case "db.watch":
      if (!manifest.services?.database || !deps.watch) return denied;
      return { data: await deps.watch({ ...scope, ...request.args }, signal) };
    case "db.query":
      if (!manifest.services?.database) return denied;
      return { data: await deps.query({ ...scope, query: request.args }) };
    case "connections.call": {
      const { alias, tool } = request.args;
      const entries = manifest.connections;
      if (!entries || !Object.hasOwn(entries, alias) || !entries[alias].allow.includes(tool)) return denied;
      return { data: await deps.connections.call({ ...scope, call: request.args }) };
    }
    case "api.call":
    case "apps.call":
    case "env.get":
    case "services.status":
    case "storage.list":
    case "storage.get":
    case "storage.upload":
    case "storage.remove":
    case "email.send":
      if (!deps.services) return denied;
      return { data: await deps.services(scope, manifest, request) };
    case "app.report":
      await recordProblem(deps.pool, scope, version, request.args);
      return { data: null };
  }
}

// A rejected call usually means a wrong table, column or tool name in the
// app's code, or a query that outgrew its limits. Describe it from the validated request, never from upstream text.
function rejection(request: PortRequest, code: string) {
  if (request.op === "db.query") return `Database ${request.args.action} on "${request.args.table}" rejected: ${code}`;
  if (request.op === "email.send" || request.op.startsWith("storage.")) return `Service ${request.op} rejected: ${code}`;
  if (request.op === "apps.call") return `Shared action ${request.args.name} rejected (${code})`;
  if (request.op === "api.call") return `API action ${request.args.name} rejected: ${code}`;
  if (request.op === "connections.call") return `Connector call ${request.args.alias}.${request.args.tool} rejected: ${code}`;
}

export function registerRuntime(app: Hono, deps: RuntimeDeps) {
  const origin = new URL(deps.publicOrigin).origin;
  const frameURL = registerAssets(app, deps.pool, origin, deps.secret);
  registerDemos(app, origin);
  registerStatic(app, origin, deps.pool, deps.signup);
  registerProblems(app, deps.pool, deps.requireActor);
  async function principal(c: Context) {
    if (c.req.header("X-Milk-Guest") === "1") {
      const guest = await identity(c, deps.pool, origin, c.req.param("slug") ?? "");
      if (!guest) authFailure(401);
      return { actor: guest.app.user, org: guest.organization, session: guest.session };
    }
    const actor = await deps.requireActor(c);
    return { actor, org: organization(c), session: undefined };
  }
  registerVisitorSessions(app, deps.pool, origin);
  app.get(routes.publicApp.path, async c => {
    c.header("Cache-Control", "private, no-store");
    requireBrowser(c, origin);
    const slug = c.req.param("slug");
    const { scope, name, version } = await selectPublic(deps.pool, slug, undefined, null, false,
      { tokenHash: visitorKey(c, origin, slug) });
    return c.json({ slug, name, version, revisionId: scope.revisionId,
      shareId: scope.publicShare, ...(scope.publicSession && c.req.header("X-Milk-Visibility") === "2" && { passwordProtected: true }),
      url: await frameURL(slug, scope, version) });
  });

  app.post(routes.publicRuntime.path, async c => {
    c.header("Cache-Control", "private, no-store");
    requireBrowser(c, origin);
    const parsed = routes.publicRuntime.input.safeParse(await body(c, origin));
    if (!parsed.success) fail(400);
    const { request } = parsed.data;
    const { id } = request;
    const slug = c.req.param("slug");
    const { scope, fields } = await selectPublic(deps.pool, slug, parsed.data, null, request.op === "auth.user",
      { tokenHash: visitorKey(c, origin, slug) });
    try {
      const result = await visitorCall(deps, scope, request, c.req.raw.signal, fields);
      if ("error" in result) return c.json({ id, ok: false, error: result.error });
      return c.json(PortResponseSchema.parse({ id, ok: true, data: result.data }));
    } catch (reason) {
      return c.json({ id, ok: false, error: serviceFailure(reason).error });
    }
  });

  app.post(routes.frame.path, async c => {
    c.header("Cache-Control", "private, no-store");
    const { actor, org, session } = await principal(c);
    const parsed = routes.frame.input.safeParse(await body(c, origin));
    if (!parsed.success) fail(400);
    const slug = c.req.param("slug");
    const selected = await selectRevision(deps.pool, slug, actor.id, org, parsed.data.revisionId, null, session);
    checkPlayer(c, selected);
    return c.json({ url: await frameURL(slug, selected.scope, selected.version) });
  });

  app.post(routes.runtime.path, async c => {
    c.header("Cache-Control", "private, no-store");
    const { actor, org, session } = await principal(c);
    const parsed = routes.runtime.input.safeParse(await body(c, origin));
    if (!parsed.success) fail(400);
    const { request, revisionId } = parsed.data;
    const selected = await selectRevision(deps.pool, c.req.param("slug"), actor.id, org, revisionId, null, session);
    checkPlayer(c, selected);
    const { id } = request;
    // An agent can inspect capabilities but cannot execute a shared operation.
    if ((request.op === "api.call" || request.op === "apps.call") && c.req.header("Authorization") !== undefined) fail(403);
    async function reject(error: { code: string; message: string }) {
      const message = rejection(request, error.code);
      // Diagnostics must never change the answer the app receives.
      if (message) await recordProblem(deps.pool, selected.scope, selected.version, { message }).catch(() => {});
      return c.json({ id, ok: false, error });
    }
    try {
      const result = await dispatch(deps, actor, selected.scope, selected.manifest, request, c.req.raw.signal, selected.version);
      if ("error" in result) return await reject(result.error);
      const response = PortResponseSchema.parse({ id, ok: true, data: result.data });
      return c.json(response);
    } catch (error) {
      const failure = serviceFailure(error);
      if (failure.status === 400 || failure.status === 413 ||
          /^(APP_|API_|SLACK_|S3_|RESEND_|EMAIL_|SERVICE_|PREVIEW_DENIED$|DISCONNECTED$|UNDECLARED_SERVICE$)/.test(failure.error.code)) {
        return reject(failure.error);
      }
      return c.json({ id, ok: false, error: failure.error });
    }
  });

  app.get(routes.data.path, async c => {
    c.header("Cache-Control", "private, no-store");
    const actor = await deps.requireActor(c);
    const table = identifier.safeParse(c.req.param("table"));
    if (!table.success) fail(400);
    const raw = c.req.query();
    const page = routes.data.input.safeParse({ ...raw,
        ...(raw.limit !== undefined && { limit: Number(raw.limit) }),
        ...(raw.offset !== undefined && { offset: Number(raw.offset) }),
    });
    if (!page.success) return c.json({ error: { code: "INVALID_QUERY", message: "Vérifiez la pagination." } }, 400);
    const { role, scope, manifest } = await selectRevision(deps.pool, c.req.param("slug"), actor.id,
      organization(c), page.data.revisionId ?? null);
    if (role === "viewer" || !manifest.services?.database) fail(403);
    try {
      const { limit, offset = 0, sort = "created_at", direction = "desc" } = page.data;
      if (limit) {
        const [rows, [count]] = await Promise.all([
          deps.query({ ...scope, query: { action: "select", table: table.data,
            page: { offset, limit, order: [{ column: sort, ascending: direction === "asc" }] } } }),
          deps.query({ ...scope, query: { action: "aggregate", table: table.data, metrics: { total: "count" } } }),
        ]);
        return c.json(routes.data.output.parse({ rows, total: count?.total }));
      }
      const rows = await deps.query({ ...scope, query: { action: "select", table: table.data } });
      return c.json(routes.data.output.parse({ rows }));
    } catch (error) {
      const failure = serviceFailure(error);
      return c.json({ error: failure.error }, failure.status);
    }
  });
}
