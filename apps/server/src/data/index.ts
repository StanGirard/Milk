import { guestJoin } from "../guests/session.js";
import { MetadataStore } from "../base/index.js";
import { changed, changeFeed } from "./changes.js";
import { analytics } from "./analytics.js";
import type { Pool, PoolClient } from "pg";
import { sharedColumns } from "./visibility.js";
import { DbQuerySchema, type DbQuery } from "../../../../packages/core/src/index.js";
import { launch, safe } from "./postgrest.js";
import { DataError, definition, extendsSchema, invalid, requestFor, revisionSchema } from "./validation.js";

export { provisionDatabase } from "./provision.js";
export { DataError } from "./validation.js";

export interface DataRequest {
  organizationId?: string;
  guestSession?: string;
  publicShare?: string;
  publicSession?: string;
  appId: string;
  environment: "production" | "preview";
  revisionId: string;
  actorId: string;
  query: DbQuery;
}

export interface DataService {
  watch(request: Omit<DataRequest, "query"> & { table: string; cursor?: string }, signal: AbortSignal): Promise<{ cursor: string }>;
  stopWatching(): void;
  query(request: DataRequest): Promise<Record<string, unknown>[]>;
  ready(): Promise<boolean>;
  close(): Promise<void>;
}

async function resolveScope(pool: Pool | PoolClient, request: Omit<DataRequest, "query">, lock = false) {
  const { appId, environment, revisionId, actorId, guestSession, publicShare } = request;
  const visitor = publicShare !== undefined;
  if (visitor && (guestSession || environment !== "production" || !publicShare || actorId !== "public")) {
    throw new DataError(403, "FORBIDDEN", "Invalid public access");
  }
  if (guestSession && environment !== "production") throw new DataError(403, "FORBIDDEN", "Published apps only");
  const principal = visitor ? `
    JOIN milk.visitor_grants p ON p.app_id=a.id AND p.share_id=$6
      AND (NOT p.protected OR EXISTS(SELECT FROM milk.visitor_sessions s
        WHERE s.share_id=p.share_id AND s.id=$7::uuid AND s.expires_at>now()))
    JOIN milk.workspace_members w ON w.organization_id=a.organization_id AND w.user_id=a.owner_id
      AND NOT w.disabled AND $4::text='public'` : guestSession ? guestJoin("$4") :
    "JOIN milk.workspace_members w ON w.organization_id = a.organization_id AND w.user_id = $4 AND NOT w.disabled";
  // A rollback can leave more columns installed than are visible to the
  // active code. Use the checked revision schema, with a file fallback for older releases.
  const { rows } = await pool.query(`
    SELECT e.schema_name, e.role_name, e.definition, r.db_schema, ${visitor ? "p.fields," : ""}
      CASE WHEN r.db_schema IS NULL THEN r.source ->> (r.manifest #>> '{services,database,schema}') END AS file
    FROM milk.apps a
    ${principal}
    LEFT JOIN milk.app_members m ON m.app_id = a.id AND m.user_id = w.user_id
    JOIN milk.revisions r ON r.app_id = a.id AND r.id = $3
    JOIN milk.environments e ON e.app_id = a.id AND e.environment = $2
      AND e.schema_name ~ '^milk_data_[0-9a-f]{32}$'
      AND e.role_name = replace(e.schema_name, 'milk_data_', 'milk_role_')
    WHERE a.id = $1 AND a.organization_id = $5 AND e.revision_id = r.id AND (
      ($2 = 'production' AND a.revision_id = r.id
        AND ${guestSession || visitor ? "true" : "(a.owner_id = w.user_id OR m.role IS NOT NULL OR a.organization_access)"})
      OR ($2 = 'preview' AND r.base_version = a.version AND r.id IS DISTINCT FROM a.revision_id
        AND exists(select from milk.open_previews p where p.id=r.id)
        AND (a.owner_id = w.user_id OR m.role = 'editor'))
    ) ${lock ? "for share of a,e,w" : ""}`, [appId, environment, revisionId, actorId, request.organizationId ?? "default", ...(visitor ? [publicShare, request.publicSession ?? null] : guestSession ? [guestSession] : [])]);
  const scope = rows[0];
  if (!scope?.file && !scope?.db_schema) throw new DataError(404, "NO_DATABASE", "Database not available");
  const schema = scope.db_schema ? definition(scope.db_schema) : revisionSchema(scope.file);
  extendsSchema(schema, definition(scope.definition));
  // Recheck the grant with the live environment, including for subscriptions.
  // Intersect with the current schema so a new release cannot publish new fields.
  if (visitor) {
    const { fields: allowed } = sharedColumns(schema, scope.fields);
    for (const [name, table] of Object.entries(schema.tables)) {
      if (table.visibility !== "team" || !Object.hasOwn(allowed, name)) {
        delete schema.tables[name];
        continue;
      }
      table.columns = Object.fromEntries(Object.entries(table.columns).filter(([field]) => allowed[name].includes(field)));
      if (!Object.keys(table.columns).length) delete schema.tables[name];
    }
  }
  // Hide report subscriptions as well as rows from external guests.
  if (guestSession) {
    for (const [name, table] of Object.entries(schema.tables)) {
      if (table.visibility === "report") delete schema.tables[name];
    }
  }
  return { actorId, schema, visitor, role: scope.role_name, profile: scope.schema_name };
}

export async function startData(options: {
  pool: Pool;
  databaseUrl: string;
  postgrestBin?: string;
  httpPort?: number;
  secret?: string;
}): Promise<DataService> {
  const { pool, databaseUrl, postgrestBin = process.env.POSTGREST_BIN || "postgrest" } = options;
  const rest = await safe(() => launch(pool, databaseUrl, postgrestBin, options.secret, options.httpPort));
  const feed = changeFeed(pool);
  return {
    ready: rest.ready,
    stopWatching: feed.close,
    close() { feed.close(); return rest.close(); },
    watch: (request, signal) => safe(async () =>
      feed.watch(await resolveScope(pool, request), request.table, request.cursor, signal)),
    query: request => safe(async () => {
      if (request.query.action === "describe") {
        const parsed = DbQuerySchema.safeParse(request.query);
        if (!parsed.success) invalid();
        const { table } = parsed.data;
        const { schema } = await resolveScope(pool, request);
        if (!Object.hasOwn(schema.tables, table)) invalid();
        return [schema.tables[table]];
      }
      const readSummary = ["aggregate", "series", "browse"].includes(request.query.action);
      if (request.publicShare !== undefined && request.query.action !== "select" && !readSummary) {
        throw new DataError(403, "FORBIDDEN", "Public access is read-only");
      }
      if (request.query.action === "increment" || readSummary) {
        const { rows, events } = await new MetadataStore(pool).transaction(async client => {
          const scope = await resolveScope(client, request, true);
          const rows = await analytics(client, scope, request.query);
          if (!rows.length || request.query.action !== "increment") return { rows, events: [] };
          await client.query("set local role none");
          const tables = new Set([request.query.table]);
          if (request.query.increment?.append) tables.add(request.query.increment.append.table);
          const events = [];
          // Take the change cursor locks in the same order for either pair.
          for (const table of [...tables].sort()) events.push(await changed(client, scope, table));
          return { rows, events };
        });
        events.forEach(feed.notify);
        return rows;
      }
      const { actorId, profile, role, schema, visitor } = await resolveScope(pool, request);
      const rows = await rest.execute(profile, role, actorId, requestFor(schema, request.query, visitor));
      if (request.query.action !== "select" && rows.length) {
        // A committed write must never appear to have failed because an
        // advisory update couldn't be recorded after PostgREST returned.
        await changed(pool, { actorId, profile, schema }, request.query.table).then(feed.notify, () => {});
      }
      return rows;
    }),
  };
}
