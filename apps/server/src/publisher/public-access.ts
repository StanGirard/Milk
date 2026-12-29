import { hashPassword } from "better-auth/crypto";
import type { PoolClient } from "pg";
import { routes, type Output } from "../../../../packages/core/src/index.js";
import { visibleColumns } from "../data/visibility.js";
import { authorize, type Access } from "./catalog.js";
import { fail } from "./errors.js";

type Settings = Output<"publicAccess">;

// The caller holds the application row lock, shared for reads and exclusive
// for changes. Bind consent to both the live version and the previous grant.
export async function publicAccess(client: PoolClient, app: Access, actor: string, change?: unknown): Promise<Settings> {
  authorize(app.role, "owner");
  const { rows: [row] } = await client.query<{
    share_id: string | null; protected: boolean | null; fields: unknown; db_schema: unknown; file: string | null;
  }>(`select p.share_id,p.protected,p.fields,r.db_schema,
        case when r.db_schema is null then r.source ->> (r.manifest #>> '{services,database,schema}') end as file
      from milk.revisions r left join milk.visitor_grants p on p.app_id=r.app_id
      where r.app_id=$1 and r.id=$2`, [app.id, app.revision_id]);
  const { fields, available } = visibleColumns(row);
  const current = { version: app.version, revisionId: app.revision_id, shareId: row.share_id,
    passwordProtected: row.protected === true, fields, available };
  if (change === undefined) return current;

  const input = routes.setPublicAccess.input.safeParse(change);
  if (!input.success) fail(400, "INVALID_INPUT", "Check public access settings");
  if (!app.version) fail(409, "DRAFT_ONLY", "Publish a version before sharing");
  const next = input.data;
  if (next.shareId !== current.shareId || next.version !== current.version || next.revisionId !== current.revisionId) {
    fail(409, "STALE_REVISION", "Reload the latest version and access settings");
  }
  for (const [table, columns] of Object.entries(next.fields ?? {})) {
    if (!Object.hasOwn(available, table) || !columns.every(name => available[table].includes(name))) {
      fail(400, "INVALID_INPUT", "Only columns from shared tables are eligible");
    }
  }

  // Deletion and replacement are a single transaction. Revoking a grant
  // also destroys its sessions, including on a password or column change.
  const passwordProtected = !!next.fields &&
    (next.password === undefined ? current.passwordProtected : next.password !== null);
  const passwordHash = next.password ? await hashPassword(next.password) : undefined;
  await client.query("delete from milk.public_apps where app_id=$1", [app.id]);
  const { rows: [previous] } = await client.query<{ password_hash: string }>(
    "delete from milk.protected_apps where app_id=$1 returning password_hash", [app.id]);
  let shareId: string | null = null;
  if (next.fields) {
    const { rows: [grant] } = passwordProtected
      ? await client.query<{ share_id: string }>(`insert into milk.protected_apps(app_id,fields,password_hash)
          values($1,$2,$3) returning share_id`, [app.id, next.fields, passwordHash ?? previous.password_hash])
      : await client.query<{ share_id: string }>(`insert into milk.public_apps(app_id,fields)
          values($1,$2) returning share_id`, [app.id, next.fields]);
    shareId = grant.share_id;
  }
  await client.query(`insert into milk.audit(app_id,actor_id,action,details)
    values ($1,$2,'public.update',$3)`, [app.id, actor, {
    public: !!shareId, passwordProtected, version: app.version, fields: next.fields ?? {},
  }]);
  return { ...current, shareId, passwordProtected, fields: next.fields ?? {} };
}
