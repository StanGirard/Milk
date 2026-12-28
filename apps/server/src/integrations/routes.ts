import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  isStripePreset, routes, sensitiveVariable, SlugSchema, VariableNameSchema, type Actor, type Integration,
} from "../../../../packages/core/src/index.js";
import { hasArchiveCredential } from "../../../../packages/core/src/credential.js";
import { body, param, requireBrowser } from "../auth/http.js";
import { MetadataStore } from "../base/index.js";
import { ConnectionError } from "../connections/errors.js";
import { access, activeMembers, authorize, locate } from "../publisher/catalog.js";
import { fail } from "../publisher/errors.js";
import { organization } from "../runtime/organization.js";
import { problem, ServiceError, type ServiceContext } from "../services/common.js";
import { verifySlack } from "./slack.js";
import { appConfig, catalog } from "./catalog.js";
import { allow, audit, change, create, current, serialize, type Session } from "./manage.js";

export function registerIntegrations(app: Hono, ctx: ServiceContext, deps: {
  publicOrigin: string; requireActor(c: Context): Promise<Actor>;
}) {
  const store = new MetadataStore(ctx.pool);

  async function handle<T>(c: Context, schema: z.ZodType<T>, work: (s: Session, input: T) => Promise<object>,
    preflight?: (s: Session, input: T) => Promise<(() => Promise<void>) | undefined>) {
    c.header("Cache-Control", "private, no-store");
    if (c.req.method !== "GET") requireBrowser(c, deps.publicOrigin);
    const actor = (await deps.requireActor(c)).id;
    const org = organization(c);
    const browser = c.req.header("Authorization") === undefined;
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

  function verify(c: Context) {
    return async (s: Session, input: { app?: string; revision?: string; key?: string; definition?: Integration }) => {
      const { key } = input;
      if (!key) return;
      const app = await scope(s, input.app);
      const row = input.revision ? await current(s, app, id(c), input.revision) : undefined;
      const definition = input.definition ?? row?.definition;
      if (definition?.kind === "slack") return () => verifySlack(ctx, key);
      if (definition?.kind !== "http" || !isStripePreset(definition)) return;
      return async () => {
        for (const action of definition.actions) {
          const balance = action.path === "/v1/balance";
          const response = await ctx.externalApi(definition, action, key, balance ? {} : { limit: 1 });
          const schema = balance ? z.object({ object: z.literal("balance"), available: z.array(z.unknown()) })
            : z.object({ object: z.literal("list"), data: z.array(z.unknown()) });
          if (!schema.safeParse(response).success) problem(502, "API_FORMAT");
        }
      };
    };
  }

  function id(c: Context) {
    const value = z.uuid().safeParse(param(c, "integration"));
    if (!value.success) problem(400, "INVALID_REQUEST");
    return value.data;
  }

  app.get(routes.integrations.path, c => handle(c, routes.integrations.input,
    s => catalog(ctx, s.db, s.org, s.admin && s.browser, s.browser ? s.actor : undefined)));
  app.get(routes.appConfig.path, c => handle(c, routes.appConfig.input, async s => {
    const app = await access(s.db, s.actor, s.org, param(c, "slug"));
    authorize(app.role, "editor");
    return appConfig(ctx, s.db, app, s.browser && app.role === "owner");
  }));
  app.post(routes.newIntegration.path, c => handle(c, routes.newIntegration.input, async (s, input) =>
    create(ctx, s, await scope(s, input.app), input), verify(c)));
  app.put(routes.changeIntegration.path, c => handle(c, routes.changeIntegration.input, async (s, input) => {
    const app = await scope(s, input.app);
    return change(ctx, s, app, await current(s, app, id(c), input.revision), input);
  }, verify(c)));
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
    if (input.allow.length && !(await activeMembers(s.db, s.org, [app.owner_id])).has(app.owner_id)) {
      problem(409, "OWNER_DISABLED");
    }
    await allow(s, app, row.id, input.allow);
    await s.db.query("update milk.integrations set revision=gen_random_uuid(),updated_at=now() where id=$1", [row.id]);
    return audit(s, app, "api.grant", { id: row.id, allow: input.allow });
  }));

  async function variable(s: Session, c: Context) {
    const app = await access(s.db, s.actor, s.org, param(c, "slug"), true);
    authorize(app.role, "owner");
    const name = param(c, "name");
    if (!VariableNameSchema.safeParse(name).success) problem(400, "VARIABLE_NAME");
    return { app, name };
  }
  app.put(routes.setVariable.path, c => handle(c, routes.setVariable.input, async (s, input) => {
    const { app, name } = await variable(s, c);
    const { value, previewValue, revision } = input;
    if (sensitiveVariable.test(name)
        || [value, previewValue].some(v => v && hasArchiveCredential("env.json", v))) {
      problem(400, "VARIABLE_SENSITIVE");
    }
    const result = await (revision ? s.db.query(`
      update milk.variables set value=$3,preview_value=$4,revision=gen_random_uuid()
      where app_id=$1 and name=$2 and revision=$5`, [app.id, name, value, previewValue ?? null, revision])
      : s.db.query(`insert into milk.variables(app_id,name,value,preview_value)
        select $1,$2,$3,$4 where (select count(*) from milk.variables where app_id=$1)<64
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
