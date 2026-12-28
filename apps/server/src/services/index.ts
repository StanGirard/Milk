import type { Context, Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import {
  EmailConfigSchema, routes, S3KeysSchema, StorageSettingsSchema, type Actor, type Manifest,
  type PortRequest, type ServiceOverview,
} from "../../../../packages/core/src/index.js";
import { body, param, requireBrowser } from "../auth/http.js";
import { registerGuests } from "../guests/index.js";
import { expireGuests } from "../guests/session.js";
import { externalApi } from "../integrations/http.js";
import { registerIntegrations } from "../integrations/routes.js";
import { apiCall, readVariable } from "../integrations/runtime.js";
import { MetadataStore } from "../base/index.js";
import { findBucket, registerBuckets, verifyBucket } from "./buckets.js";
import { vault } from "../connections/vault.js";
import { access, activeMembers, authorize, type Access } from "../publisher/catalog.js";
import { fail } from "../publisher/errors.js";
import { organization } from "../runtime/organization.js";
import type { Scope } from "../runtime/access.js";
import { open, problem, seal, ServiceError, stored, writeConfig, type ServiceContext } from "./common.js";
import { mailKey, sendEmail } from "./mail.js";
import { resend } from "./resend.js";
import { s3 } from "./s3.js";
import { linkSender, registerSenders, verifySender } from "./senders.js";
import { quota, releaseStaleUploads, storage } from "./storage.js";

export const simulatedApis = false;

type Dependencies = {
  pool: Pool; publicOrigin: string; secret: string;
  requireActor(c: Context): Promise<Actor>;
} & Partial<Pick<ServiceContext, "resend" | "objects" | "externalApi" | "mcp" | "simulation">>;
export type ServiceRequest = Extract<PortRequest, { op: "services.status" | "env.get" | "api.call" | "email.send" | `storage.${string}` }>;
export type ServiceHandler = (scope: Scope, manifest: Manifest, request: ServiceRequest) => Promise<unknown>;

export function serviceContext(deps: Dependencies): ServiceContext {
  return { pool: deps.pool, vault: vault(deps.secret), resend: deps.resend ?? resend(), objects: deps.objects ?? s3(),
    externalApi: deps.externalApi ?? externalApi(), mcp: deps.mcp, simulation: deps.simulation };
}

export async function overview(client: PoolClient, app: Access, privateSettings: boolean): Promise<ServiceOverview> {
  const { rows: [current] } = await client.query<{ manifest: Manifest }>(
    "select manifest from milk.revisions where app_id=$1 and id=$2", [app.id, app.revision_id]);
  const declared = current.manifest.services;
  const email = await stored(client, app.id, "email");
  const files = await stored(client, app.id, "storage");
  const { rows: [usage] } = await client.query(`select count(*)::int as files, coalesce(sum(size),0) as bytes
    from milk.files where app_id=$1 and preview_id is null and ready`, [app.id]);
  const { rows: [mail] } = await client.query(`select count(*) filter(where state='sent')::int as sent,
    count(*) filter(where state='failed')::int as failed from milk.mail_events
    where app_id=$1 and created_at>=now()-interval '24 hours'`, [app.id]);
  return {
    email: {
      declared: !!declared?.email, enabled: !!email?.enabled, configured: !!email?.ciphertext,
      sent: mail.sent, failed: mail.failed, ...(privateSettings && email?.ciphertext && { settings: email.settings }),
    },
    storage: {
      visibility: declared?.storage?.visibility, enabled: !!files?.enabled,
      configured: files?.settings.provider === "milk" || !!files?.ciphertext,
      files: usage.files, bytes: Number(usage.bytes), limit: quota[files?.settings.provider ?? "milk"],
      ...(privateSettings && files && { settings: files.settings }),
    },
  };
}

export function registerServices(app: Hono, deps: Dependencies): ServiceHandler {
  const ctx = serviceContext(deps);
  registerIntegrations(app, ctx, deps);
  registerGuests(app, ctx, deps);
  registerSenders(app, ctx, deps);
  registerBuckets(app, ctx, deps);
  const store = new MetadataStore(deps.pool);
  // Only an owner's browser may configure providers. Read-only status stays
  // available to editors and to agents, without provider settings or secrets.
  async function scope(c: Context, write: boolean, read = false) {
    if (!read) requireBrowser(c, deps.publicOrigin);
    const actor = await deps.requireActor(c);
    const org = organization(c);
    const slug = param(c, "slug");
    return { actor, run: <T>(work: (client: PoolClient, a: Access) => Promise<T>) =>
      store.transaction(async client => {
        if (!(await activeMembers(client, org, [actor.id])).has(actor.id)) fail(403, "FORBIDDEN", "Inactive member");
        const a = await access(client, actor.id, org, slug, write);
        authorize(a.role, read ? "editor" : "owner");
        const value = await work(client, a);
        if (write) {
          const action = c.req.path.endsWith("/services") ? "service.toggle"
            : c.req.path.endsWith("/email") ? "email" : "storage";
          await client.query("insert into milk.audit(actor_id,app_id,action,details) values ($1,$2,$3,'{}')",
            [actor.id, a.id, action + "." + c.req.method.toLowerCase()]);
        }
        return value;
      }) };
  }

  async function handle(c: Context, fn: () => Promise<object>) {
    try {
      return c.json(await fn());
    } catch (error) {
      if (error instanceof ServiceError) fail(error.status, error.code, "Service unavailable. Check the service settings.");
      throw error;
    }
  }

  async function credential(c: Context, key?: string) {
    const { run } = await scope(c, false);
    return run(async (client, a) => {
      if (key) return { a, key };
      const previous = await stored(client, a.id, "email");
      if (!previous || previous.settings.senderId) problem(409, "NOT_CONFIGURED");
      return { a, key: (await open(ctx, a, "email", previous, mailKey)).key, previous };
    });
  }

  app.get(routes.services.path, c => handle(c, async () => {
    const { run } = await scope(c, false, true);
    return run(async (client, a) => routes.services.output.parse(await overview(client, a,
      a.role === "owner" && c.req.header("Authorization") === undefined)));
  }));
  app.patch(routes.toggleService.path, c => handle(c, async () => {
    const { run } = await scope(c, true);
    const { service, enabled } = await body(c, routes.toggleService.input);
    return run(async (client, a) => {
      const row = await stored(client, a.id, service);
      if (!row || (enabled && !row.ciphertext && !("provider" in row.settings && row.settings.provider === "milk"))) {
        problem(409, "NOT_CONFIGURED");
      }
      if (service === "email" && !enabled) await expireGuests(client, a.id);
      await client.query("update milk.app_services set enabled=$3,updated_at=now() where app_id=$1 and service=$2",
        [a.id, service, enabled]);
      return { ok: true };
    });
  }));
  app.post(routes.mailDomains.path, c => handle(c, async () => {
    const input = await body(c, routes.mailDomains.input);
    const { key } = await credential(c, input.key);
    return ctx.resend.domains(key);
  }));
  app.put(routes.configureEmail.path, c => handle(c, async () => {
    const input = await body(c, routes.configureEmail.input);
    if ("senderId" in input) {
      const { run } = await scope(c, true);
      return run((db, binding) => linkSender(ctx, db, binding, input.senderId));
    }
    const { key, ...settings } = input;
    const checked = await credential(c, key);
    const sender = EmailConfigSchema.parse(settings);
    await verifySender(ctx, checked.key, sender.from);
    const { run } = await scope(c, true);
    return run(async (client, a) => {
      if (a.id !== checked.a.id || a.owner_id !== checked.a.owner_id ||
          (checked.previous && (await stored(client, a.id, "email"))?.ciphertext !== checked.previous.ciphertext)) {
        problem(409, "CONFIG_CHANGED");
      }
      const ciphertext = await seal(ctx, a, "email", sender, { key: checked.key });
      await writeConfig(client, a, "email", sender, ciphertext);
      return { ok: true };
    });
  }));
  app.post(routes.testEmail.path, c => handle(c, async () => {
    const { actor, run } = await scope(c, false);
    await body(c, routes.testEmail.input);
    const a = await run(async (_client, a) => a);
    if (!a.version) problem(409, "DRAFT_ONLY");
    return sendEmail(ctx, {
      appId: a.id, organizationId: a.organization_id, revisionId: a.revision_id, actorId: actor.id, environment: "production",
    }, { to: actor.email.toLowerCase(), subject: "Milk · Test de l’expéditeur",
      text: "Ce message confirme la configuration de Resend pour " + a.slug + " dans Milk." }, "test");
  }));

  app.put(routes.configureStorage.path, c => handle(c, async () => {
    const { run } = await scope(c, false);
    const initial = await run(async (_client, a) => a);
    const input = await body(c, routes.configureStorage.input);
    let encrypted: string | null = null;
    const privateBucket = input.provider === "s3" ? StorageSettingsSchema.parse({
      provider: input.provider, endpoint: input.endpoint, region: input.region, bucket: input.bucket,
    }) : undefined;
    if (input.provider === "s3" && privateBucket?.provider === "s3") {
      const keys = S3KeysSchema.parse({ accessKeyId: input.accessKeyId, secretAccessKey: input.secretAccessKey });
      await verifyBucket(ctx, privateBucket, keys, initial.id);
      encrypted = await seal(ctx, initial, "storage", privateBucket, keys);
    }
    const after = await scope(c, true);
    return after.run(async (client, a) => {
      if (initial.id !== a.id || initial.owner_id !== a.owner_id) problem(409, "CONFIG_CHANGED");
      const settings = input.provider === "team" ? {
        ...(await findBucket(client, a.organization_id, input.bucketId, true)).settings, bucketId: input.bucketId,
      } : privateBucket ?? { provider: "milk" as const };
      if (input.provider === "team") encrypted = await seal(ctx, a, "storage", settings, { bucketId: input.bucketId });
      const previous = (await stored(client, a.id, "storage"))?.settings;
      if (previous?.provider === "s3" && (settings.provider !== "s3" ||
          previous.endpoint !== settings.endpoint || previous.bucket !== settings.bucket)) {
        await releaseStaleUploads(client, a.id);
        const existing = await client.query("select from milk.files where app_id=$1 and provider='s3' limit 1", [a.id]);
        if (existing.rowCount) problem(409, "BUCKET_IN_USE");
      }
      await writeConfig(client, a, "storage", settings, encrypted);
      return { ok: true };
    });
  }));
  for (const service of ["email", "storage"] as const) {
    const route = service === "email" ? routes.forgetEmail : routes.forgetStorage;
    app.delete(route.path, c => handle(c, async () => {
      const { run } = await scope(c, true);
      await body(c, route.input);
      return run(async (client, a) => {
        if (service === "email") await expireGuests(client, a.id);
        // Keep the bucket binding while stored files still refer to it.
        await client.query(`update milk.app_services set enabled=false,ciphertext=null,updated_at=now()
          where app_id=$1 and service=$2`, [a.id, service]);
        return { ok: true };
      });
    }));
  }
  return async (scope, manifest, request) => {
    if (request.op === "env.get") return readVariable(ctx, scope, request.args.name);
    if (request.op === "api.call") return apiCall(ctx, scope, manifest, request.args);
    if (request.op === "services.status") {
      const environment = scope.environment;
      const files = manifest.services?.storage?.visibility ?? "off";
      const email = !scope.guestSession && manifest.services?.email;
      if (environment === "preview") return { environment, email: email ? "simulated" : "off", storage: files };
      if (!email && files === "off") return { environment, email: "off", storage: "off" };
      // Only public capability flags cross the sandbox boundary. The player
      // never learns which key, sender address or bucket implements them.
      const { rows } = await ctx.pool.query<{ service: string; recipients: string }>(
        `select service,settings->>'recipients' as recipients from milk.app_services where app_id=$1
           and enabled and (ciphertext is not null or settings->>'provider'='milk')`, [scope.appId]);
      const allowed = email ? rows.find(r => r.service === "email")?.recipients : undefined;
      return {
        environment, email: allowed === "members" || allowed === "any" ? allowed : "off",
        storage: rows.some(r => r.service === "storage") ? files : "off",
      };
    }
    if (request.op === "email.send") {
      if (!manifest.services?.email) problem(403, "UNDECLARED_SERVICE");
      return sendEmail(ctx, scope, request.args);
    }
    return storage(ctx, scope, manifest, request);
  };
}
