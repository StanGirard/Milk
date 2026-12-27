import type { Context, Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import { routes, SlugSchema, type Actor, type Memberships, type Organization } from "../../../../packages/core/src/index.js";
import { displayOrganizationName, MetadataStore } from "../base/index.js";
import { selectedOrganization } from "./access.js";
import { claimInvite, createOrganization } from "./credentials.js";
import { attemptLimit, body, fail, param } from "./http.js";

async function list(db: Pool | PoolClient, user: string, current: string): Promise<Memberships> {
  const { rows } = await db.query<Organization & { google: boolean }>(`
    SELECT o.id, o.name, m.is_admin AS "isAdmin",
      EXISTS (SELECT FROM public.account WHERE "userId" = $1 AND "providerId" = 'google') AS google
      FROM milk.workspace_members m JOIN milk.organizations o ON o.id = m.organization_id
     WHERE m.user_id = $1 AND NOT m.disabled ORDER BY m.created_at, o.id`, [user]);
  if (!rows.some(row => row.id === current)) fail(401);
  const memberships: Memberships = {
    current, organizations: rows.map(({ id, name, isAdmin }) => ({ id, name: displayOrganizationName(name), isAdmin })),
  };
  if (rows[0].google) memberships.loginProvider = "google";
  return memberships;
}

export function registerOrganizations(app: Hono, store: MetadataStore, sessionActor: (c: Context) => Promise<Actor>) {
  const limitAccept = attemptLimit();

  async function select(c: Context, user: Actor, destination: (db: PoolClient) => Promise<string>) {
    return store.transaction(async db => {
      const id = await destination(db);
      const member = await db.query(`
        SELECT 1 FROM milk.workspace_members WHERE organization_id = $1 AND user_id = $2
          AND NOT disabled FOR SHARE`, [id, user.id]);
      if (!member.rowCount) fail(404);
      // Compare the original selection so two tabs cannot overwrite each
      // other's switch or consume an invitation for a stale session.
      const changed = await db.query(`
        UPDATE public."session" s SET organization_id = $1
         WHERE s.id = $2 AND s."userId" = $3 AND s."expiresAt" > now() AND ${selectedOrganization} = $4`,
        [id, c.get("milkSessionId"), user.id, c.get("milkOrganizationId")]);
      if (!changed.rowCount) fail(403);
      return list(db, user.id, id);
    });
  }

  app.get(routes.organizations.path, async c => {
    const user = await sessionActor(c);
    const result = await list(store.pool, user.id, c.get("milkOrganizationId"));
    const requested = c.req.query("app");
    if (requested !== undefined && result.organizations.length > 1) {
      // Deep links can offer a switch, never perform it on GET. Slugs are
      // global. Return no hint at all for inaccessible or unknown apps.
      const slug = SlugSchema.safeParse(requested);
      if (!slug.success) fail(400);
      const { rows } = await store.pool.query<{ organization_id: string }>(`
        SELECT a.organization_id FROM milk.apps a
        JOIN milk.workspace_members m ON m.organization_id = a.organization_id
          AND m.user_id = $1 AND NOT m.disabled
        LEFT JOIN milk.app_members g ON g.app_id = a.id AND g.user_id = m.user_id
        WHERE a.slug = $2 AND a.organization_id <> $3
          AND (a.owner_id = m.user_id OR g.role IS NOT NULL OR a.organization_access)`,
        [user.id, slug.data, result.current]);
      const target = rows[0]?.organization_id;
      if (target && result.organizations.some(org => org.id === target)) result.destination = target;
    }
    return c.json(result);
  });

  app.post(routes.createOrganization.path, async c => {
    const user = await sessionActor(c);
    const { name } = await body(c, routes.createOrganization.input);
    return c.json(await select(c, user, async db => {
      const id = await createOrganization(db, name);
      await db.query(`INSERT INTO milk.workspace_members(organization_id, user_id, is_admin)
        VALUES ($1, $2, true)`, [id, user.id]);
      return id;
    }));
  });

  app.patch(routes.renameOrganization.path, async c => {
    const user = await sessionActor(c);
    const id = param(c, "id");
    if (id !== c.get("milkOrganizationId")) fail(404);
    const { name } = await body(c, routes.renameOrganization.input);
    const updated = await store.pool.query(`
      UPDATE milk.organizations o SET name = $1 FROM milk.workspace_members m
       WHERE o.id = $2 AND m.organization_id = o.id AND m.user_id = $3 AND m.is_admin AND NOT m.disabled`,
      [name, id, user.id]);
    if (!updated.rowCount) fail(403);
    return c.json(await list(store.pool, user.id, id));
  });

  app.post(routes.switchOrganization.path, async c => {
    const user = await sessionActor(c);
    await body(c, routes.switchOrganization.input);
    return c.json(await select(c, user, async () => param(c, "id")));
  });

  app.post(routes.acceptInvite.path, async c => {
    const user = await sessionActor(c);
    limitAccept(user.id);
    const { token } = await body(c, routes.acceptInvite.input);
    return c.json(await select(c, user, async db => {
      // The session is valid even when the invitation is not.
      const id = await claimInvite(db, token, user.email) ?? fail(403);
      const added = await db.query(`
        INSERT INTO milk.workspace_members(organization_id, user_id) VALUES ($1, $2)
        ON CONFLICT DO NOTHING`, [id, user.id]);
      if (!added.rowCount) fail(403);
      return id;
    }));
  });
}
