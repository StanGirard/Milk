import type { Pool } from "pg";
import type { DbQuery } from "../../../../packages/core/src/index.js";
import { launch, safe } from "./postgrest.js";
import { DataError, definition, extendsSchema, requestFor, revisionSchema } from "./validation.js";

export { provisionDatabase } from "./provision.js";
export { DataError } from "./validation.js";

export interface DataRequest {
  organizationId?: string;
  appId: string;
  environment: "production" | "preview";
  revisionId: string;
  actorId: string;
  query: DbQuery;
}

export interface DataService {
  query(request: DataRequest): Promise<Record<string, unknown>[]>;
  ready(): Promise<boolean>;
  close(): Promise<void>;
}

async function resolveScope(pool: Pool, request: DataRequest) {
  const { appId, environment, revisionId, actorId } = request;
  // A rollback can leave more columns installed than are visible to the
  // active code. Read only that revision's schema file, never its entire tree.
  const { rows } = await pool.query(`
    SELECT e.schema_name, e.role_name, e.definition,
      r.source ->> (r.manifest #>> '{services,database,schema}') AS file
    FROM milk.apps a
    JOIN milk.workspace_members w ON w.organization_id = a.organization_id AND w.user_id = $4 AND NOT w.disabled
    LEFT JOIN milk.app_members m ON m.app_id = a.id AND m.user_id = w.user_id
    JOIN milk.revisions r ON r.app_id = a.id AND r.id = $3
    JOIN milk.environments e ON e.app_id = a.id AND e.environment = $2
      AND e.schema_name ~ '^milk_data_[0-9a-f]{32}$'
      AND e.role_name = replace(e.schema_name, 'milk_data_', 'milk_role_')
    WHERE a.id = $1 AND a.organization_id = $5 AND e.revision_id = r.id AND (
      ($2 = 'production' AND a.revision_id = r.id
        AND (a.owner_id = w.user_id OR m.role IS NOT NULL OR a.organization_access))
      OR ($2 = 'preview' AND r.base_version = a.version AND r.id IS DISTINCT FROM a.revision_id
        AND NOT EXISTS (SELECT FROM milk.activations h WHERE h.app_id = a.id AND h.revision_id = r.id)
        AND (a.owner_id = w.user_id OR m.role = 'editor'))
    )`, [appId, environment, revisionId, actorId, request.organizationId ?? "default"]);
  const scope = rows[0];
  if (!scope?.file) throw new DataError(404, "NO_DATABASE", "Database not available");
  const schema = revisionSchema(scope.file);
  extendsSchema(schema, definition(scope.definition));
  return { actorId, schema, role: scope.role_name, profile: scope.schema_name };
}

export async function startData(options: {
  pool: Pool;
  databaseUrl: string;
  postgrestBin?: string;
  secret?: string;
}): Promise<DataService> {
  const { pool, databaseUrl, postgrestBin = process.env.POSTGREST_BIN || "postgrest" } = options;
  const rest = await safe(() => launch(pool, databaseUrl, postgrestBin, options.secret));
  return {
    ready: rest.ready,
    close: rest.close,
    query: request => safe(async () => {
      const { actorId, profile, role, schema } = await resolveScope(pool, request);
      return rest.execute(profile, role, actorId, requestFor(schema, request.query));
    }),
  };
}
