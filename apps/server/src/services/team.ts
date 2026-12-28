import type { Context } from "hono";
import type { PoolClient } from "pg";
import type { Actor } from "../../../../packages/core/src/index.js";
import { requireBrowser } from "../auth/http.js";
import { MetadataStore } from "../base/index.js";
import { fail } from "../publisher/errors.js";
import { organization } from "../runtime/organization.js";
import { problem, ServiceError, type ServiceContext } from "./common.js";

export type TeamDependencies = { publicOrigin: string; requireActor(c: Context): Promise<Actor> };

export function teamResource(ctx: ServiceContext, deps: TeamDependencies) {
  const store = new MetadataStore(ctx.pool);

  return async function handle(c: Context, admin: boolean, work: (session: {
    org: string; actor: string; run: <T>(fn: (db: PoolClient, admin: boolean) => Promise<T>) => Promise<T>;
  }) => Promise<object>) {
    requireBrowser(c, deps.publicOrigin);
    const actor = (await deps.requireActor(c)).id;
    const org = organization(c);
    // Recheck the membership after any remote calls, in the same transaction
    // as the write. Verification never holds a pooled connection.
    const run = <T>(fn: (db: PoolClient, admin: boolean) => Promise<T>) => store.transaction(async db => {
      const { rows: [member] } = await db.query<{ admin: boolean }>(`select is_admin as admin
        from milk.workspace_members where organization_id=$1 and user_id=$2 and not disabled for share`, [org, actor]);
      if (!member || (admin && !member.admin)) problem(403, "FORBIDDEN");
      return fn(db, member.admin);
    });
    try {
      return c.json(await work({ org, actor, run }));
    } catch (error) {
      if (error instanceof ServiceError) fail(error.status, error.code, "Check the service and your organization settings.");
      throw error;
    }
  };
}
