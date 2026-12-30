import { createHash } from "node:crypto";
import { requireBrowser } from "../auth/http.js";
import { analyze } from "../../../../packages/core/src/analyze.js";
import type { Context, Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import { MAX_DEPLOY_BYTES, routes, SchedulePolicySchema, type Actor } from "../../../../packages/core/src/index.js";
import { MetadataStore, type ProvisionDatabase } from "../base/index.js";
import { stored, writeConfig, type ServiceContext } from "../services/common.js";
import { organization } from "../runtime/organization.js";
import { hostname } from "../domains/dns.js";
import { activeSchema, baseForDraft, planSchema, prepareDraft } from "./drafts.js";
import { exchangeLayout } from "./cards.js";
import { editorFiles, editFiles } from "./editor.js";
import { publicAccess } from "./public-access.js";
import { audience } from "./audience.js";
import { validateArchive } from "./archive.js";
import { fail } from "./errors.js";
import {
  access, audit, authorize, catalog, checkout, checkoutDraft, detail, favorite, hidden, inventory, liveCover, type ConnectionStatusReader,
} from "./catalog.js";
import { control, remove, transfer } from "./lifecycle.js";
import { discard, observe, review } from "./review.js";
import { activate, deploy } from "./releases.js";
import { starter } from "./starters.js";

export type PublisherDependencies = {
  pool: Pool;
  publicOrigin: string;
  requireActor(c: Context): Promise<Actor>;
  requireAdmin(c: Context): Promise<Actor>;
  provisionDatabase: ProvisionDatabase;
  connectionStatus?: ConnectionStatusReader;
  domainDestination?(host: string): Promise<string | undefined>;
  simulatedApis?: boolean;
  mcp?: ServiceContext["mcp"];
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

// Older clients validate strict response shapes. Only v2 understands protected links.
function visibility(c: Context) {
  const version = c.req.header("X-Milk-Visibility");
  return version === "2" ? 2 : version === "1" ? 1 : 0;
}

// Older clients expect new jobs to stay paused and reject additional response keys.
function schedules(c: Context) {
  const raw = c.req.header("X-Milk-Schedules");
  if (raw === undefined) return;
  const parsed = SchedulePolicySchema.safeParse(raw);
  if (!parsed.success) fail(400, "INVALID_INPUT", "Choose a schedule policy");
  return parsed.data;
}

export function registerPublisher(app: Hono, deps: PublisherDependencies) {
  const store = new MetadataStore(deps.pool);
  function run<T>(c: Context, actor: string, work: (client: PoolClient, organizationId: string) => Promise<T>, admin = false) {
    const organizationId = organization(c);
    return store.transaction(async client => {
      const active = await client.query(`select from milk.workspace_members
        where user_id=$1 and organization_id=$3 and not disabled and (not $2::boolean or is_admin) for share`, [actor, admin, organizationId]);
      if (!active.rowCount) fail(403, "FORBIDDEN", "Active membership required");
      return work(client, organizationId);
    });
  }

  // Resolve only configured app hosts. Complete any DNS checks before
  // locking current membership and app access. Never fetch the URL.
  app.post(routes.resolveAppLink.path, async c => {
    const { id } = await deps.requireActor(c);
    const parsed = routes.resolveAppLink.input.safeParse(await body(c));
    const host = parsed.success && hostname(parsed.data.host, true);
    if (!host) fail(400, "INVALID_INPUT", "Expected an app hostname");
    const slug = await deps.domainDestination?.(host) ?? hidden();
    return c.json(await run(c, id, async (client, org) => {
      const current = await access(client, id, org, slug);
      if (!current.version) hidden();
      return { slug };
    }));
  });
  app.get(routes.apps.path, async c => {
    const { id } = await deps.requireActor(c);
    const drafts = c.req.header("X-Milk-Drafts") === "1";
    // Old CLIs require a positive version and reject extra summary keys.
    const legacy = !drafts && !!c.req.header("Authorization");
    const previews = drafts && c.req.header("X-Milk-Previews") === "1";
    c.header("Cache-Control", "private, no-store");
    const result = await run(c, id, (client, org) => catalog(client, id, org, drafts, legacy, visibility(c), previews));
    if (previews) {
      // Only compare after rechecking organization membership and every app grant.
      const hash = createHash("sha256").update(id).update(JSON.stringify(result)).digest("base64url");
      const tag = '"' + hash + '"';
      c.header("ETag", tag);
      if (c.req.header("If-None-Match") === tag) return c.body(null, 304);
    }
    return c.json(result);
  });
  app.get(routes.cover.path, async (c, next) => {
    // A grant or rollback can make a 404 valid again. Include Hono's error responses.
    await next();
    c.header("Cache-Control", "private, no-store");
  }, async c => {
    const { id } = await deps.requireActor(c);
    const slug = parameter(c, "slug");
    const revision = parameter(c, "revisionId");
    const image = await run(c, id, async (client, org) =>
      liveCover(client, await access(client, id, org, slug), revision));
    return c.body(image.bytes, 200, {
      "Content-Type": image.mime,
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
  });
  app.get(routes.inventory.path, async c => {
    const { id } = await deps.requireAdmin(c);
    return c.json(await run(c, id, inventory, true));
  });
  for (const operation of ["detail", "checkout", "checkoutDraft", "audit", "schema"] as const) {
    app.get(routes[operation].path, async c => {
      const { id } = await deps.requireActor(c);
      const slug = parameter(c, "slug");
      c.header("Cache-Control", "private, no-store");
      const data = await run(c, id, async (client, org) => {
        const scope = await access(client, id, org, slug);
        if (operation === "schema") return activeSchema(client, scope);
        if (operation === "audit") return audit(client, scope);
        if (operation === "checkout") return checkout(client, scope);
        if (operation === "checkoutDraft") return checkoutDraft(client, scope, parameter(c, "revisionId"));
        return detail(client, scope, id, deps.connectionStatus, visibility(c));
      });
      return c.json(data);
    });
  }
  app.post(routes.schemaPlan.path, async c => {
    const { id } = await deps.requireActor(c);
    const slug = parameter(c, "slug");
    const candidate = routes.schemaPlan.input.safeParse(await body(c, 5 * 1024 * 1024));
    if (!candidate.success) fail(400, "INVALID_INPUT", "Expected a Milk database schema or null");
    c.header("Cache-Control", "private, no-store");
    return c.json(await run(c, id, async (client, org) =>
      planSchema(client, await access(client, id, org, slug), candidate.data)));
  });
  for (const method of ["get", "put"] as const) {
    app[method](routes.publicAccess.path, async c => {
      requireBrowser(c, deps.publicOrigin);
      const { id } = await deps.requireActor(c);
      c.header("Cache-Control", "private, no-store");
      const write = method === "put";
      const update = write ? await body(c, 65536) : undefined;
      const slug = parameter(c, "slug");
      const { passwordProtected, ...settings } = await run(c, id, async (client, org) =>
        publicAccess(client, await access(client, id, org, slug, write), id, update));
      return c.json(visibility(c) === 2 ? { ...settings, passwordProtected } : settings);
    });
    app[method](routes.audience.path, async c => {
      const { id } = await deps.requireActor(c);
      c.header("Cache-Control", "private, no-store");
      const slug = parameter(c, "slug");
      const write = method === "put";
      const update = write ? await body(c) : undefined;
      return c.json(await run(c, id, async (client, org) => {
        const scope = await access(client, id, org, slug, write);
        const result = await audience(client, scope, id, update);
        const format = visibility(c);
        if (!format) return result;
        const grant = await client.query("select protected from milk.visitor_grants where app_id=$1", [scope.id]);
        return { ...result, public: !!grant.rowCount, ...(format === 2 && { passwordProtected: grant.rows[0]?.protected === true }) };
      }));
    });
  }
  app.put(routes.favorite.path, async c => {
    const { id } = await deps.requireActor(c);
    const parsed = routes.favorite.input.safeParse(await body(c));
    if (!parsed.success) fail(400, "INVALID_INPUT", "Expected favorite flag");
    const slug = parameter(c, "slug");
    return c.json(await run(c, id, async (client, org) =>
      favorite(client, await access(client, id, org, slug), id, parsed.data.favorite)));
  });
  app.post(routes.transfer.path, async c => {
    const { id } = await deps.requireActor(c);
    const parsed = routes.transfer.input.safeParse(await body(c));
    if (!parsed.success) fail(400, "INVALID_INPUT", "Expected a member ID");
    const slug = parameter(c, "slug");
    return c.json(await run(c, id, async (client, org) =>
      transfer(client, await control(client, id, org, slug), id, parsed.data.userId)));
  });
  app.delete(routes.deleteApp.path, async c => {
    const { id } = await deps.requireActor(c);
    const parsed = routes.deleteApp.input.safeParse(await body(c));
    const slug = parameter(c, "slug");
    if (!parsed.success || parsed.data.confirm !== slug) {
      fail(400, "CONFIRMATION_REQUIRED", "Repeat the app slug to delete it");
    }
    // Usually a single transaction. See dropStalePreviews for the exception.
    let pending: string | undefined;
    do {
      pending = await run(c, id, async (client, org) =>
        remove(client, await control(client, id, org, slug, pending), id));
    } while (pending);
    return c.json({ ok: true });
  });
  app.get(routes.review.path, async c => {
    c.header("Cache-Control", "private, no-store");
    const { id } = await deps.requireActor(c);
    return c.json(await run(c, id, async (db, org) =>
      review(db, await access(db, id, org, parameter(c, "slug")), parameter(c, "revisionId"), deps)));
  });
  app.post(routes.observation.path, async c => {
    requireBrowser(c, deps.publicOrigin);
    const { id } = await deps.requireActor(c);
    const input = routes.observation.input.safeParse(await body(c));
    if (!input.success) fail(400, "INVALID_INPUT", "Check observation parameters.");
    return c.json(await run(c, id, async (db, org) =>
      observe(db, await access(db, id, org, parameter(c, "slug")), parameter(c, "revisionId"), input.data.event)));
  });
  app.post(routes.discard.path, async c => {
    const { id } = await deps.requireActor(c);
    const input = routes.discard.input.safeParse(await body(c));
    if (!input.success) fail(400, "INVALID_INPUT", "Check draft parameters.");
    return c.json(await run(c, id, async (db, org) =>
      discard(db, await access(db, id, org, parameter(c, "slug"), true), id, parameter(c, "revisionId"), input.data.version)));
  });
  app.get(routes.checks.path, async c => {
    const { id } = await deps.requireActor(c);
    return c.json(await run(c, id, async (client, org) => {
      const scope = await access(client, id, org, parameter(c, "slug"));
      if (scope.role === "viewer") fail(403, "FORBIDDEN", "Editor access required");
      const { rows } = await client.query(`select id as "revisionId", diagnostics from milk.revisions
        where app_id=$1 and diagnostics is not null and (id=$2 or (base_version=$3 and id in (select id from milk.open_previews where app_id=$1)))
        order by (id=$2) desc, created_at desc limit 50`, [scope.id, scope.revision_id, scope.version]);
      return routes.checks.output.parse({ checks: rows });
    }));
  });
  for (const resource of ["editor", "exchangeLayout"] as const) app.get(routes[resource].path, async c => {
    requireBrowser(c, deps.publicOrigin);
    const { id } = await deps.requireActor(c);
    const slug = parameter(c, "slug");
    const revisionId = parameter(c, "revisionId");
    c.header("Cache-Control", "private, no-store");
    const { base, version } = await run(c, id, async (client, org) => {
      const current = await access(client, id, org, slug);
      return { base: await baseForDraft(client, current, { revisionId, version: current.version }, resource === "exchangeLayout"), version: current.version };
    });
    if (resource === "exchangeLayout") return c.json(exchangeLayout(base));
    return c.json({ ...editorFiles(base), revisionId, version });
  });
  for (const operation of ["createDraft", "editDraft"] as const) {
    app.post(routes[operation].path, async c => {
      if (operation === "editDraft") requireBrowser(c, deps.publicOrigin);
      const { id } = await deps.requireActor(c);
      const limit = operation === "editDraft" ? MAX_DEPLOY_BYTES : 64 * 1024;
      const parsed = routes[operation].input.safeParse(await body(c, limit));
      if (!parsed.success) fail(400, "INVALID_INPUT", "Check draft parameters");
      const provision = "storage" in parsed.data && parsed.data.storage?.provision;
      if (provision) requireBrowser(c, deps.publicOrigin);
      const slug = parameter(c, "slug");
      const base = await run(c, id, async (client, org) =>
        baseForDraft(client, await access(client, id, org, slug), parsed.data));
      const archive = validateArchive("files" in parsed.data ? editFiles(base, parsed.data) : prepareDraft(base, parsed.data));
      const diagnostics = analyze(archive.input, archive.db?.schema);
      return c.json(await run(c, id, async (client, organizationId) => {
        const current = await access(client, id, organizationId, slug, true);
        if (base.appId !== current.id || archive.input.manifest.app !== slug) fail(409, "VERSION_CONFLICT", "Refresh this app");
        if (provision) {
          authorize(current.role, "owner");
          // Only a new space, and only while a live page cannot use it.
          // The configuration and the draft are committed together.
          const declared = await client.query(`select from milk.revisions
            where app_id=$1 and id=$2 and manifest#>'{services,storage}' is not null`, [current.id, current.revision_id]);
          if (declared.rowCount || await stored(client, current.id, "storage")) {
            fail(409, "CONFIG_CHANGED", "Storage already exists. Review the current settings in Studio.");
          }
          await writeConfig(client, current, "storage", { provider: "milk" }, null);
          await client.query("insert into milk.audit(actor_id,app_id,action,details) values ($1,$2,'storage.put','{}')", [id, current.id]);
        }
        return deploy({ ...deps, actor: id, organizationId, client, via: c.req.header("Authorization") ? "token" : "browser" }, archive, diagnostics);
      }));
    });
  }
  for (const action of ["starter", "deploy"] as const) {
    app.post(routes[action].path, async c => {
      const { id } = await deps.requireActor(c);
      const archive = action === "starter"
        ? await starter(await body(c))
        : validateArchive(await body(c, MAX_DEPLOY_BYTES));
      // Analyze outside the transaction so parsing never holds the app lock.
      const diagnostics = analyze(archive.input, archive.db?.schema);
      return c.json(await run(c, id, (client, organizationId) =>
        deploy({ ...deps, actor: id, organizationId, client, schedules: schedules(c), via: c.req.header("Authorization") ? "token" : "browser" }, archive, diagnostics)));
    });
  }
  for (const action of ["promote", "rollback"] as const) {
    app.post(routes[action].path, async c => {
      const { id } = await deps.requireActor(c);
      const parsed = routes[action].input.safeParse(await body(c));
      if (!parsed.success) fail(400, "INVALID_INPUT", "Expected live version");
      const revision = parameter(c, "revisionId");
      return c.json(await run(c, id, (client, organizationId) =>
        activate({ ...deps, actor: id, organizationId, client, schedules: schedules(c), via: c.req.header("Authorization") ? "token" : "browser" },
          action, revision, parsed.data.version, parsed.data.expectedShareId)));
    });
  }
}
