import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  routes, SlugSchema, type Actor,
} from "../../../../packages/core/src/index.js";
import { resources, setTeamVariable, removeTeamVariable, validateVariable } from "./resources.js";
import { body, param, requireBrowser } from "../auth/http.js";
import { MetadataStore } from "../base/index.js";
import { ConnectionError } from "../connections/errors.js";
import { access, activeMembers, authorize, locate } from "../publisher/catalog.js";
import { fail } from "../publisher/errors.js";
import { organization } from "../runtime/organization.js";
import { problem, ServiceError, type ServiceContext } from "../services/common.js";
import { createSecret, removeSecret, rotation } from "../secrets/manage.js";
import { accepts } from "../secrets/values.js";
import { destination, resolveTarget } from "./binding.js";
import { verifyProvider } from "./verify.js";
import { appConfig, catalog } from "./catalog.js";
import { allow, audit, change, create, credential, current, serialize, type Session } from "./manage.js";

export function registerIntegrations(app: Hono, ctx: ServiceContext, deps: {
  publicOrigin: string; requireActor(c: Context): Promise<Actor>;
}) {
  const store = new MetadataStore(ctx.pool);

  async function handle<T>(c: Context, schema: z.ZodType<T>, work: (s: Session, input: T) => Promise<object>,
    preflight?: (s: Session, input: T) => Promise<(() => Promise<void>) | undefined>) {
    c.header("Cache-Control", "private, no-store");
    const browser = c.req.header("Authorization") === undefined;
    // Only creation accepts a device token. Keep the cookie + origin check
    // for browser writes and for all changes to existing resources.
    const cliCreate = !browser && c.req.method === "POST" && c.req.path === routes.newIntegration.path
      && c.req.header("Cookie") === undefined && c.req.header("Origin") === undefined;
    if (c.req.method !== "GET" && !cliCreate) requireBrowser(c, deps.publicOrigin);
    const actor = (await deps.requireActor(c)).id;
    const org = organization(c);
    const input = await body(c, schema);
    try {
      const run = <R>(fn: (s: Session, input: T) => Promise<R>) => store.transaction(async db => {
        const admin = (await activeMembers(db, org, [actor])).get(actor);
        if (admin === undefined) problem(403, "FORBIDDEN");
        return fn({ db, org, actor, admin, browser }, input);
      });
      // Do not hold an application or database lock during a provider call.
      if (preflight) await (await run(preflight))?.();
      return c.json(await run(work));
    } catch (error) {
      if (error instanceof ServiceError || error instanceof ConnectionError) {
        fail(error.status, error.code, "Check the connection and app permissions.");
      }
      throw error;
    }
  }

  async function scope(s: Session, slug?: string) {
    await serialize(s);
    if (slug === undefined) {
      if (!s.admin) problem(403, "FORBIDDEN");
      return null;
    }
    if (!SlugSchema.safeParse(slug).success) problem(400, "INVALID_REQUEST");
    const app = await access(s.db, s.actor, s.org, slug, true);
    authorize(app.role, "owner");
    return app;
  }

  function verification(c: Context) {
    type Input = z.infer<typeof routes.newIntegration.input> | z.infer<typeof routes.changeIntegration.input>;
    let account: string | null | undefined;
    return {
      get account() { return account; },
      async prepare(s: Session, input: Input) {
        if (!s.browser) {
          // A device can supply a new credential. Only the browser can
          // authorize use of an existing vault reference with a provider.
          if (!input.key || input.secret) problem(403, "FORBIDDEN");
          const token = c.req.header("Authorization")!.slice(7);
          if (JSON.stringify(input).includes(token)) problem(400, "API_SENSITIVE_SETTING");
        }
        if (!input.key && !input.secret && !input.definition) return;
        const app = await scope(s, input.app);
        const row = "revision" in input ? await current(s, app, id(c), input.revision) : undefined;
        const definition = input.definition ?? row?.definition;
        if (!definition) problem(400, "INVALID_REQUEST");
        const key = await credential(ctx, s, app, input, definition, row);
        const { url } = await resolveTarget(ctx, s.org, definition, s.db);
        accepts(destination(definition, url), key);
        return async () => { account = await verifyProvider(ctx, definition, key); };
      },
    };
  }

  function id(c: Context, field = "integration") {
    const value = z.uuid().safeParse(param(c, field));
    if (!value.success) problem(400, "INVALID_REQUEST");
    return value.data;
  }

  app.get(routes.integrations.path, c => handle(c, routes.integrations.input,
    s => catalog(ctx, s.db, s.org, s.admin && s.browser, s.browser ? s.actor : undefined,
      s.browser || c.req.header("X-Milk-Mcp-Tools") === "1")));
  app.get(routes.connectionTarget.path, c => handle(c, routes.connectionTarget.input, async s => {
    // Pin exactly the application and owner selected by an administrator.
    // The creation transaction rechecks both under lock in checkProjects.
    if (!s.admin) problem(403, "FORBIDDEN");
    const slug = SlugSchema.safeParse(param(c, "slug"));
    if (!slug.success) problem(400, "INVALID_REQUEST");
    const target = await locate(s.db, s.org, slug.data);
    return { id: target.id, ownerId: target.owner_id };
  }));
  app.get(routes.appConfig.path, c => handle(c, routes.appConfig.input, async s => {
    const app = await access(s.db, s.actor, s.org, param(c, "slug"));
    authorize(app.role, "editor");
    return appConfig(ctx, s.db, app, s.browser && app.role === "owner", ["1", "2"].includes(c.req.header("X-Milk-Visibility") ?? ""),
      s.browser || c.req.header("X-Milk-Mcp-Tools") === "1");
  }));
  app.post(routes.createSecret.path, c => handle(c, routes.createSecret.input, async (s, input) =>
    createSecret(ctx, s, await scope(s, input.app), input.name, input.value, input.returnRef)));
  app.put(routes.rotateSecret.path, c => {
    const update = rotation(ctx, param(c, "secret"));
    return handle(c, routes.rotateSecret.input,
      async (s, input) => update.apply(s, await scope(s, input.app), input),
      async (s, input) => {
        id(c, "secret");
        return update.prepare(s, await scope(s, input.app), input);
      });
  });
  app.delete(routes.removeSecret.path, c => handle(c, routes.removeSecret.input, async (s, input) =>
    removeSecret(s, await scope(s, input.app), id(c, "secret"), input.revision)));
  app.post(routes.newIntegration.path, c => {
    const check = verification(c);
    return handle(c, routes.newIntegration.input, async (s, input) =>
      create(ctx, s, await scope(s, input.app), input, check.account ?? null), check.prepare);
  });
  app.put(routes.changeIntegration.path, c => {
    const check = verification(c);
    return handle(c, routes.changeIntegration.input, async (s, input) => {
      const app = await scope(s, input.app);
      return change(ctx, s, app, await current(s, app, id(c), input.revision), input, check.account);
    }, check.prepare);
  });
  app.delete(routes.removeIntegration.path, c => handle(c, routes.removeIntegration.input, async (s, input) => {
    const app = await scope(s, input.app);
    const row = await current(s, app, id(c), input.revision);
    await s.db.query("delete from milk.integrations where id=$1", [row.id]);
    return audit(s, app, "api.delete", { id: row.id });
  }));
  app.put(routes.grantApi.path, c => handle(c, routes.grantApi.input, async (s, input) => {
    await scope(s);
    const app = await locate(s.db, s.org, param(c, "slug"), true);
    if (app.id !== input.appId) problem(409, "CONFIG_CHANGED");
    const row = await current(s, null, id(c), input.revision);
    if (!input.allow.every(name => row.definition.actions.some(a => a.name === name))) problem(400, "API_UNKNOWN_ACTION");
    if (input.request) {
      const { name, revisionId } = input.request;
      const requested = await s.db.query(`select from milk.revisions r join milk.apps a on a.id=r.app_id
        where a.id=$1 and r.id=$2 and r.manifest#>'{services,api}' ? $3
        and (r.id=a.revision_id or exists(select from milk.open_previews p where p.id=r.id))`,
      [app.id, revisionId, name]);
      if (!requested.rowCount || !row.definition.actions.some(a => a.name === name)) problem(409, "CONFIG_CHANGED");
    }
    if (input.allow.length && !(await activeMembers(s.db, s.org, [app.owner_id])).has(app.owner_id)) {
      problem(409, "OWNER_DISABLED");
    }
    await allow(s, app, row.id, input.allow);
    await s.db.query("update milk.integrations set revision=gen_random_uuid(),updated_at=now() where id=$1", [row.id]);
    return audit(s, app, "api.grant", { id: row.id, allow: input.allow });
  }));

  app.get(routes.resources.path, c => handle(c, routes.resources.input, resources));
  app.put(routes.setTeamVariable.path, c => handle(c, routes.setTeamVariable.input, async (s, input) => {
    await scope(s);
    return setTeamVariable(s, param(c, "name"), input);
  }));
  app.delete(routes.removeTeamVariable.path, c => handle(c, routes.removeTeamVariable.input, async (s, { revision }) => {
    await scope(s);
    return removeTeamVariable(s, param(c, "name"), revision);
  }));

  async function variable(s: Session, c: Context) {
    const app = await access(s.db, s.actor, s.org, param(c, "slug"), true);
    authorize(app.role, "owner");
    const name = param(c, "name");
    validateVariable(name);
    return { app, name };
  }
  app.put(routes.setVariable.path, c => handle(c, routes.setVariable.input, async (s, input) => {
    const { app, name } = await variable(s, c);
    const { value, previewValue, revision } = input;
    validateVariable(name, value, previewValue);
    const result = await (revision ? s.db.query(`
      update milk.variables set value=$3,preview_value=$4,revision=gen_random_uuid()
      where app_id=$1 and name=$2 and revision=$5`, [app.id, name, value, previewValue ?? null, revision])
      : s.db.query(`insert into milk.variables(app_id,name,value,preview_value)
        select $1,$2,$3,$4 where (select count(*) from milk.variables where app_id=$1)<64
          and not exists(select from milk.secrets where app_id=$1 and name=$2)
        on conflict do nothing`, [app.id, name, value, previewValue ?? null]));
    if (!result.rowCount) problem(409, revision ? "CONFIG_CHANGED" : "VARIABLE_CONFLICT");
    return audit(s, app, "env.set", { name });
  }));
  app.delete(routes.removeVariable.path, c => handle(c, routes.removeVariable.input, async (s, { revision }) => {
    const { app, name } = await variable(s, c);
    const changed = await s.db.query("delete from milk.variables where app_id=$1 and name=$2 and revision=$3",
      [app.id, name, revision]);
    if (!changed.rowCount) problem(409, "CONFIG_CHANGED");
    return audit(s, app, "env.delete", { name });
  }));
}
