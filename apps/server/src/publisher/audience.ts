import type { PoolClient } from "pg";
import { z } from "zod";
import { authorize, type Access } from "./catalog.js";
import { fail } from "./errors.js";

const input = z.strictObject({ organization: z.boolean() });

export async function audience(client: PoolClient, app: Access, actor: string, update?: unknown) {
  authorize(app.role, "owner");
  if (update === undefined) return { organization: app.organization_access };

  const parsed = input.safeParse(update);
  if (!parsed.success) fail(400, "INVALID_INPUT", "Expected organization flag");
  if (parsed.data.organization !== app.organization_access) {
    await client.query("update milk.apps set organization_access=$2 where id=$1",
      [app.id, parsed.data.organization]);
    await client.query(`insert into milk.audit(app_id,actor_id,action,details)
      values ($1,$2,'audience.update',$3)`, [app.id, actor, parsed.data]);
  }
  return parsed.data;
}
