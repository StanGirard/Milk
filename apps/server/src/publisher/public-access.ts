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
    share_id: string | null; fields: unknown; db_schema: unknown; file: string | null;
  }>(`select p.share_id,p.fields,r.db_schema,
        case when r.db_schema is null then r.source ->> (r.manifest #>> '{services,database,schema}') end as file
      from milk.revisions r left join milk.public_apps p on p.app_id=r.app_id
      where r.app_id=$1 and r.id=$2`, [app.id, app.revision_id]);
  const { fields, available } = visibleColumns(row);
  const current = { version: app.version, revisionId: app.revision_id, shareId: row.share_id, fields, available };
  if (change === undefined) return current;

  const input = routes.setPublicAccess.input.safeParse(change);
  if (!input.success) fail(400, "INVALID_INPUT", "Choose public columns");
  if (!app.version) fail(409, "DRAFT_ONLY", "Publish a version before sharing");
  const next = input.data;
  if (next.shareId !== current.shareId || next.version !== current.version || next.revisionId !== current.revisionId) {
    fail(409, "STALE_REVISION", "Reload the latest version and access settings");
  }
  let shareId: string | null = null;
  if (next.fields) {
    for (const [table, columns] of Object.entries(next.fields)) {
      if (!Object.hasOwn(available, table) || !columns.every(name => available[table].includes(name))) {
        fail(400, "INVALID_INPUT", "Only columns from shared tables are eligible");
      }
    }
    const { rows: [grant] } = await client.query<{ share_id: string }>(
      `insert into milk.public_apps(app_id,fields) values($1,$2)
         on conflict(app_id) do update set share_id=excluded.share_id,fields=excluded.fields,updated_at=now()
         returning share_id`, [app.id, next.fields]);
    shareId = grant.share_id;
  } else {
    await client.query("delete from milk.public_apps where app_id=$1", [app.id]);
  }
  await client.query(`insert into milk.audit(app_id,actor_id,action,details)
    values ($1,$2,'public.update',$3)`, [app.id, actor, {
    public: !!shareId, version: app.version, fields: next.fields ?? {},
  }]);
  return { ...current, shareId, fields: next.fields ?? {} };
}
