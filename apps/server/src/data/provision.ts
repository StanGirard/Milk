import { randomUUID } from "node:crypto";
import { escapeIdentifier as ident, type PoolClient } from "pg";
import type { DatabaseSchema, Seed } from "../../../../packages/core/src/index.js";
import type { ProvisionDatabase } from "../base/index.js";
import { conflict, definition, extendsSchema, invalid, revisionSchema, validateSeed } from "./validation.js";

const sqlType = { text: "text", boolean: "boolean", number: "double precision", json: "jsonb" };
const subject = "(current_setting('request.jwt.claims', true)::jsonb ->> 'sub')";

async function createEnvironment(client: PoolClient) {
  const suffix = randomUUID().replaceAll("-", "");
  const schema = "milk_data_" + suffix;
  const role = "milk_role_" + suffix;
  const { rows } = await client.query("SHOW server_version_num");
  const options = Number(rows[0].server_version_num) >= 160000
    ? " WITH ADMIN FALSE, INHERIT FALSE, SET TRUE" : "";
  await client.query(`
    CREATE ROLE ${role} NOLOGIN NOINHERIT;
    GRANT ${role} TO milk_authenticator${options};
    GRANT ${role} TO current_user${options ? " WITH INHERIT FALSE, SET TRUE" : ""};
    CREATE SCHEMA ${schema};
    REVOKE ALL ON SCHEMA ${schema} FROM PUBLIC;
    GRANT USAGE ON SCHEMA ${schema} TO ${role};
  `);
  return { schema_name: schema, role_name: role, definition: { tables: {} } };
}

async function addTables(client: PoolClient, namespace: string, role: string,
  previous: DatabaseSchema, next: DatabaseSchema) {
  for (const [name, table] of Object.entries(next.tables)) {
    const path = ident(namespace) + "." + ident(name);
    const old = previous.tables[name];
    if (!old) {
      const visible = table.visibility === "personal" ? "user_id = " + subject : subject + " IS NOT NULL";
      const policy = table.visibility === "report"
        ? `CREATE POLICY members ON ${path} FOR SELECT TO ${ident(role)}
             USING (left(${subject}, 6) <> 'guest_');
           CREATE POLICY snapshots ON ${path} FOR INSERT TO ${ident(role)}
             WITH CHECK (current_setting('request.jwt.claims', true)::jsonb->>'milk_job' = 'true'
               AND ${subject} like 'job/%');`
        : `CREATE POLICY members ON ${path} TO ${ident(role)} USING (${visible}) WITH CHECK (${visible});`;
      await client.query(`
        CREATE TABLE ${path} (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id text NOT NULL DEFAULT ${subject},
          created_at timestamptz NOT NULL DEFAULT now()
        );
        REVOKE ALL ON ${path} FROM PUBLIC;
        ALTER TABLE ${path} ENABLE ROW LEVEL SECURITY;
        ${policy}
      `);
    }
    const additions = Object.entries(table.columns).filter(([key]) => !old?.columns[key]);
    if (additions.length) {
      const changes = additions.map(([key, type]) => "ADD COLUMN " + ident(key) + " " + sqlType[type]);
      await client.query(`ALTER TABLE ${path} ${changes.join(", ")}`);
    }
  }
}

// Replace all grants on every activation, including rollback. Revoking
// table privileges also removes the corresponding column privileges.
async function applyGrants(client: PoolClient, namespace: string, role: string, schema: DatabaseSchema) {
  await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${ident(namespace)} FROM ${ident(role)}`);
  for (const [name, table] of Object.entries(schema.tables)) {
    const columns = Object.keys(table.columns).map(ident).join(", ");
    const privileges = ["SELECT (id, user_id, created_at)"];
    if (columns) privileges.push(`SELECT (${columns}), INSERT (${columns})`);
    if (table.visibility !== "report") {
      privileges.push("DELETE");
      if (columns) privileges.push(`UPDATE (${columns})`);
    }
    await client.query(`GRANT ${privileges.join(", ")}
      ON ${ident(namespace)}.${ident(name)} TO ${ident(role)}`);
  }
}

// Initial fixtures belong to the preview author. This runs once, inside the
// publishing transaction, before the schema is visible to the REST process.
async function seedPreview(client: PoolClient, namespace: string, seed: Seed, actor: string) {
  for (const [name, rows] of Object.entries(seed)) {
    if (!rows.length) continue;
    const path = ident(namespace) + "." + ident(name);
    const keys = [...new Set(rows.flatMap(row => Object.keys(row)))].map(ident).join(", ");
    await client.query(`INSERT INTO ${path} (user_id, ${keys})
      SELECT $1, ${keys} FROM jsonb_populate_recordset(NULL::${path}, $2::jsonb)`,
    [actor, JSON.stringify(rows)]);
  }
}

// A rollback hides later columns without dropping them. A new branch only
// needs to extend the active revision, but it cannot redefine a hidden name.
function mergeInstallation(physical: DatabaseSchema, next: DatabaseSchema) {
  const merged = { tables: { ...physical.tables } };
  for (const [name, table] of Object.entries(next.tables)) {
    merged.tables[name] = {
      visibility: table.visibility,
      columns: { ...physical.tables[name]?.columns, ...table.columns },
    };
  }
  extendsSchema(physical, merged);
  return merged;
}

export const provisionDatabase: ProvisionDatabase = async (client, request) => {
  const { appId, environment, revisionId, actorId } = request;
  if (!actorId || !["production", "preview"].includes(environment)) invalid();
  const schema = definition(request.schema);
  const seed = request.seed === undefined ? undefined : validateSeed(schema, request.seed);
  const { rows } = await client.query(`
    SELECT environment, schema_name, role_name, definition, revision_id
    FROM milk.environments WHERE app_id = $1
      AND (environment = 'production' OR revision_id = $2) FOR UPDATE`, [appId, revisionId]);
  const live = rows.find(row => row.environment === "production");
  const existing = rows.find(row => row.environment === environment);
  if (existing && environment === "preview") {
    extendsSchema(definition(existing.definition), schema);
    extendsSchema(schema, definition(existing.definition));
    return;
  }

  let installed = schema;
  if (live) {
    const physical = definition(live.definition);
    // The app pointer may already name the candidate. Use the activation
    // log under the publisher's app lock, excluding the incoming activation
    // from both the comparison and the test for a prior release of this ID.
    const { rows: [active] } = await client.query(`
      WITH latest AS (
        SELECT version, revision_id FROM milk.activations
        WHERE app_id = $1 ORDER BY version DESC LIMIT 1
      )
      SELECT r.manifest #> '{services,database}' IS NOT NULL AS enabled,
        r.db_schema, CASE WHEN r.db_schema IS NULL THEN r.source ->> (r.manifest #>> '{services,database,schema}') END AS file,
        EXISTS (SELECT FROM milk.activations h
          WHERE h.app_id = $1 AND h.revision_id = $2 AND h.version <= prev.version) AS historical
      FROM latest
      JOIN milk.activations prev ON prev.app_id = $1 AND prev.version = latest.version
        - CASE WHEN $3 = 'production' AND latest.revision_id = $2 THEN 1 ELSE 0 END
      JOIN milk.revisions r ON r.app_id = prev.app_id AND r.id = prev.revision_id`,
    [appId, revisionId, environment]);
    if (!active) conflict();
    if (environment === "production" && active.historical) {
      // Keep all physical columns through rollback, including their types.
      extendsSchema(schema, physical);
      installed = physical;
    } else {
      if (active.enabled) {
        if (!active.db_schema && !active.file) invalid();
        extendsSchema(active.db_schema ? definition(active.db_schema) : revisionSchema(active.file), schema);
      }
      const merged = mergeInstallation(physical, schema);
      if (environment === "production") installed = merged;
    }
  }
  const target = existing ?? await createEnvironment(client);
  const { schema_name: namespace, role_name: role } = target;
  await addTables(client, namespace, role, definition(target.definition), installed);
  await applyGrants(client, namespace, role, schema);
  if (existing) {
    await client.query(`UPDATE milk.environments SET revision_id = $2, definition = $3
      WHERE app_id = $1 AND environment = 'production'`, [appId, revisionId, installed]);
  } else {
    await client.query(`INSERT INTO milk.environments
      (app_id, environment, revision_id, schema_name, role_name, definition)
      VALUES ($1, $2, $3, $4, $5, $6)`,
    [appId, environment, revisionId, namespace, role, schema]);
    if (environment === "preview" && seed) await seedPreview(client, namespace, seed, actorId);
  }
  // PostgreSQL delivers these only on commit.
  await client.query("NOTIFY pgrst, 'reload config'; NOTIFY pgrst, 'reload schema'");
};
