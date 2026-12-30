import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { organizations } from "../../migrations/002_organizations.js";
import { lifecycle } from "../../migrations/003_lifecycle.js";
import { jobTests } from "../../migrations/023_job_tests.js";
import { jobDiagnostics } from "../../migrations/025_job_diagnostics.js";
import { jobHealth } from "../../migrations/026_job_health.js";
import { teamVariables } from "../../migrations/022_team_variables.js";
import { protectedApps } from "../../migrations/024_protected_apps.js";
import { publicApps } from "../../migrations/021_public_apps.js";
import { appExchanges } from "../../migrations/020_app_exchanges.js";
import { resourceGrants } from "../../migrations/019_resource_grants.js";
import { jobClaims } from "../../migrations/018_job_claims.js";
import { diagnostics } from "../../migrations/017_diagnostics.js";
import { reviews } from "../../migrations/016_reviews.js";
import { secrets } from "../../migrations/015_secrets.js";
import { teamStorage } from "../../migrations/014_team_storage.js";
import { integrations } from "../../migrations/013_integrations.js";
import { teamSenders } from "../../migrations/012_team_senders.js";
import { revisionMetadata } from "../../migrations/011_revision_metadata.js";
import { guests } from "../../migrations/010_guests.js";
import { changes } from "../../migrations/009_changes.js";
import { jobs } from "../../migrations/008_jobs.js";
import { services } from "../../migrations/007_services.js";
import { zones } from "../../migrations/006_zones.js";
import { drafts } from "../../migrations/005_drafts.js";
import { appProblems } from "../../migrations/004_app_problems.js";
import {
  FilesSchema, ManifestSchema, OrganizationNameSchema, type DatabaseSchema, type Seed,
} from "../../../../packages/core/src/index.js";

export type ProvisionDatabase = (client: PoolClient, request: {
  appId: string;
  environment: "production" | "preview";
  revisionId: string;
  actorId: string;
  schema: DatabaseSchema;
  seed?: Seed;
}) => Promise<void>;

const revision = z.strictObject({
  id: z.string(),
  appId: z.string(),
  authorId: z.string(),
  baseVersion: z.int().nonnegative(),
  manifest: ManifestSchema,
  source: FilesSchema,
  assets: FilesSchema,
  changes: z.array(z.string()),
  createdAt: z.date(),
});
export type StoredRevision = z.infer<typeof revision>;

export class MetadataStore {
  constructor(readonly pool: Pool) {}

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    // The pool stops listening while a client is checked out. An unhandled
    // error event for a lost connection would end the whole process. Queries
    // on that client reject, which rolls back and discards it below.
    const lost = () => {};
    client.on("error", lost);
    try {
      await client.query("BEGIN");
      const result = await work(client);
      const end = await client.query("COMMIT");
      if (end.command !== "COMMIT") throw new Error("Metadata transaction aborted");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      client.off("error", lost);
      client.release(discard);
    }
  }

  // Internal storage primitive. Callers must authorize before retrieving source.
  async getRevision(slug: string, revisionId: string): Promise<StoredRevision | null> {
    const { rows } = await this.pool.query(`
      SELECT r.id, r.app_id AS "appId", r.author_id AS "authorId",
             r.base_version AS "baseVersion", r.manifest, r.source, r.assets,
             r.changes, r.created_at AS "createdAt"
      FROM milk.revisions r JOIN milk.apps a ON r.app_id = a.id
      WHERE a.slug = $1 AND r.id = $2`, [slug, revisionId]);
    return rows.length ? revision.parse(rows[0]) : null;
  }
}

// Early installations accepted unrestricted display names. Keep the
// stored value intact until an administrator explicitly renames it.
export function displayOrganizationName(value?: string) {
  return OrganizationNameSchema.safeParse(value).data ?? "Mon organisation";
}

export async function migrate(pool: Pool): Promise<void> {
  // Add new migrations here. A changed list runs again in full, in this order.
  const migrations = [
    await readFile("apps/server/migrations/001_metadata.sql", "utf8"),
    organizations, lifecycle, appProblems, drafts, zones, services, jobs, changes, guests, revisionMetadata, teamSenders, integrations, teamStorage, secrets, reviews, diagnostics, jobClaims, resourceGrants, appExchanges, publicApps, teamVariables, jobTests, protectedApps,
    jobDiagnostics, jobHealth,
  ];
  const applied = createHash("sha256").update(migrations.join("\0")).digest("hex");
  await new MetadataStore(pool).transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('milk.metadata'), 1)");
    // Even idempotent DDL locks whole tables, which can deadlock with a
    // publish on the serving release. Skip statements that already ran.
    const { rows } = await client.query(
      "SELECT obj_description(to_regnamespace('milk'), 'pg_namespace') AS applied");
    if (rows[0].applied === applied) return;
    await client.query("SET LOCAL search_path = pg_catalog");
    await client.query("SELECT set_config('milk.organization_name', $1, true)",
      [displayOrganizationName(process.env.MILK_ORGANIZATION_NAME)]);
    for (const migration of migrations) await client.query(migration);
    await client.query(`COMMENT ON SCHEMA milk IS '${applied}'`);
  });
}
