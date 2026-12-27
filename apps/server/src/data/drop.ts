import type { PoolClient } from "pg";

type Environment = { environment: string; revision_id: string; schema_name: string; role_name: string };

// The caller holds the app lock and owns the transaction, as for provisioning.
// PostgreSQL rolls back schema, role and membership removal with it.
async function drop(client: PoolClient, appId: string, environments: Environment[]) {
  for (const { environment, revision_id, schema_name, role_name } of environments) {
    // Never interpolate a name that the provisioner could not have generated.
    if (!/^milk_data_[0-9a-f]{32}$/.test(schema_name) ||
        role_name !== schema_name.replace("milk_data_", "milk_role_")) {
      throw new Error("Unexpected environment name");
    }
    await client.query(`DROP SCHEMA IF EXISTS ${schema_name} CASCADE; DROP ROLE IF EXISTS ${role_name}`);
    await client.query("DELETE FROM milk.environments WHERE app_id = $1 AND environment = $2 AND revision_id = $3",
      [appId, environment, revision_id]);
  }
  if (environments.length) await client.query("NOTIFY pgrst, 'reload config'; NOTIFY pgrst, 'reload schema'");
}

// PostgreSQL keeps some fifteen locks per dropped table until commit. A few
// hundred old previews would exhaust its shared lock table. Previews based on
// an earlier version can never be opened again, so release them in batches
// first. Returns true while a full batch was dropped and more may remain.
const batch = 10;
export async function dropStalePreviews(client: PoolClient, appId: string) {
  const { rows } = await client.query<Environment>(`
    SELECT e.environment, e.revision_id, e.schema_name, e.role_name
    FROM milk.environments e JOIN milk.revisions r ON r.app_id = e.app_id AND r.id = e.revision_id
    JOIN milk.apps a ON a.id = e.app_id
    WHERE e.app_id = $1 AND e.environment = 'preview' AND r.base_version < a.version
    ORDER BY e.revision_id LIMIT ${batch}`, [appId]);
  await drop(client, appId, rows);
  return rows.length === batch;
}

export async function dropDatabase(client: PoolClient, appId: string) {
  const { rows } = await client.query<Environment>(`SELECT environment, revision_id, schema_name, role_name
    FROM milk.environments WHERE app_id = $1 ORDER BY environment, revision_id`, [appId]);
  await drop(client, appId, rows);
}
