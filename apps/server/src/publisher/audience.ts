import type { PoolClient } from "pg";
import { AudienceSchema } from "../../../../packages/core/src/index.js";
import { authorize, type Access } from "./catalog.js";
import { fail } from "./errors.js";

export async function audience(client: PoolClient, app: Access, actor: string, update?: unknown) {
  authorize(app.role, "owner");
  if (update === undefined) return { organization: app.organization_access };

  const parsed = AudienceSchema.safeParse(update);
  if (!parsed.success) fail(400, "INVALID_INPUT", "Expected organization flag");
  if (!app.version && parsed.data.organization) fail(409, "DRAFT_ONLY", "Publish a draft before sharing with viewers");
  if (parsed.data.organization !== app.organization_access) {
    await client.query("update milk.apps set organization_access=$2 where id=$1",
      [app.id, parsed.data.organization]);
    await client.query(`insert into milk.audit(app_id,actor_id,action,details)
      values ($1,$2,'audience.update',$3)`, [app.id, actor, parsed.data]);
  }
  return parsed.data;
}
