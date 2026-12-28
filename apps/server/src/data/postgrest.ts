import { spawn, type ChildProcess } from "node:child_process";
import { hkdfSync, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { escapeIdentifier, type Pool } from "pg";
import { SignJWT } from "jose";
import { isPortJson } from "../../../../packages/core/src/records.js";
import { MetadataStore } from "../base/index.js";
import { DataError, invalid, maxRows, tooManyRows, type requestFor } from "./validation.js";

const host = "127.0.0.1";
const login = "milk_authenticator";

function unavailable() {
  return new DataError(503, "DATA_UNAVAILABLE", "Database service unavailable");
}

const maxResultBytes = 10 * 1024 * 1024;

// Bound error bodies as well as row arrays, even without a Content-Length.
export async function readResult(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw unavailable();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxResultBytes) {
        await reader.cancel();
        throw new DataError(413, "DATA_TOO_LARGE", "Database response exceeds 10 MiB");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
}

async function configure(pool: Pool, password: string) {
  await new MetadataStore(pool).transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('milk.data'), 1)");
    const { rows } = await client.query(`SELECT current_database() AS db,
      EXISTS (SELECT FROM pg_roles WHERE rolname = $1) AS present`, [login]);
    if (!rows[0].present) await client.query("CREATE ROLE milk_authenticator LOGIN NOINHERIT");

    // Fail closed on unexpected role attributes or memberships, including
    // inherited privileges or admin rights in a restored cluster.
    const unsafe = await client.query(`
      WITH roles AS (
        SELECT role_name AS name, false AS auth FROM milk.environments
        UNION ALL SELECT 'milk_authenticator', true
      )
      SELECT FROM roles e LEFT JOIN pg_roles r ON r.rolname = e.name
      WHERE r.oid IS NULL OR r.rolcanlogin <> e.auth OR r.rolinherit OR r.rolsuper
        OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication
        OR r.rolconfig IS NOT NULL
        OR EXISTS (
          SELECT FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
          WHERE m.member = r.oid AND (NOT e.auth OR m.admin_option
            OR (to_jsonb(m)->>'inherit_option')::boolean
            OR NOT (to_jsonb(m)->>'set_option')::boolean
            OR g.rolname NOT IN (SELECT role_name FROM milk.environments))
        )
        OR (NOT e.auth AND NOT pg_has_role('milk_authenticator', r.oid, 'MEMBER'))
        OR has_schema_privilege(r.oid, 'milk', 'USAGE')
        OR has_database_privilege(r.oid, current_database(), 'CREATE')
        OR has_schema_privilege(r.oid, 'public', 'CREATE')
        OR EXISTS (
          SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname IN ('user','session','account','verification')
            AND has_any_column_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE')
        )
        OR (e.auth AND EXISTS (
          SELECT FROM milk.environments d WHERE has_schema_privilege(r.oid, d.schema_name, 'USAGE')
        ))
    `);
    if (unsafe.rowCount) throw unavailable();
    // Upgrade existing schemas for server-side summaries and atomic updates.
    // PostgreSQL 16+ allows SET without inheriting the role's permissions.
    const { rows: [version] } = await client.query("show server_version_num");
    const flags = Number(version.server_version_num) >= 160000;
    const pending = await client.query<{ role_name: string }>(`select role_name from milk.environments
      where role_name ~ '^milk_role_[0-9a-f]{32}$' and not pg_has_role(current_user, role_name, $1)`,
      [flags ? "SET" : "MEMBER"]);
    for (const { role_name } of pending.rows) await client.query("grant " + escapeIdentifier(role_name) +
      " to current_user" + (flags ? " with inherit false, set true" : ""));
    await client.query(`GRANT CONNECT ON DATABASE ${escapeIdentifier(rows[0].db)} TO milk_authenticator`);
    // The password is always hex. Never forward SQL errors or
    // the metadata owner's connection string to the child or log.
    await client.query(`ALTER ROLE milk_authenticator PASSWORD '${password}'`);
    await client.query(`
      CREATE SCHEMA IF NOT EXISTS milk_empty;
      REVOKE ALL ON SCHEMA milk_empty FROM PUBLIC;
      CREATE SCHEMA IF NOT EXISTS milk_rest;
      REVOKE ALL ON SCHEMA milk_rest FROM PUBLIC;
      GRANT USAGE ON SCHEMA milk_rest TO milk_authenticator;
      CREATE OR REPLACE FUNCTION milk_rest.configure() RETURNS void
      LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
        SELECT set_config('pgrst.db_schemas',
          'milk_empty' || coalesce(',' || string_agg(schema_name, ',' ORDER BY schema_name), ''), true)
        FROM milk.environments WHERE schema_name ~ '^milk_data_[0-9a-f]{32}$'
      $$;
      REVOKE ALL ON FUNCTION milk_rest.configure() FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION milk_rest.configure() TO milk_authenticator;
    `);
  });
}

async function ports(httpPort?: number) {
  const sockets = [];
  const selected: string[] = [];
  try {
    // All listeners stay reserved until we have two distinct ports. A host
    // can provide an HTTP port in the OS ephemeral range, including in CI.
    while (selected.length < 2) {
      const socket = createServer();
      sockets.push(socket);
      socket.listen(0, host);
      await once(socket, "listening");
      const address = socket.address();
      if (!address || typeof address === "string") throw unavailable();
      if (address.port !== httpPort) selected.push(String(address.port));
    }
    return selected;
  } finally {
    for (const socket of sockets) socket.close();
  }
}

// The cluster-wide login must survive a readiness handover. Keep this
// derivation stable across releases and separate from all other key uses.
function loginPassword(installationSecret?: string) {
  if (installationSecret === undefined) return randomBytes(32).toString("hex");
  if (Buffer.byteLength(installationSecret) < 32) throw unavailable();
  const bytes = hkdfSync("sha256", installationSecret, "milk", "postgres/milk_authenticator/password/v1", 32);
  return Buffer.from(bytes).toString("hex");
}

export async function launch(pool: Pool, databaseUrl: string, bin: string, installationSecret?: string, httpPort?: number) {
  const uri = new URL(databaseUrl);
  if (!["postgres:", "postgresql:"].includes(uri.protocol)) throw unavailable();
  uri.username = login;
  uri.password = loginPassword(installationSecret);
  // libpq query parameters can override credentials in the authority.
  for (const key of [...uri.searchParams.keys()]) {
    if (!["sslmode", "sslrootcert", "connect_timeout"].includes(key)) uri.searchParams.delete(key);
  }
  await configure(pool, uri.password);
  const jwtSecret = randomBytes(32).toString("hex");
  const key = new TextEncoder().encode(jwtSecret);
  let [port, admin] = await ports(httpPort);
  const env = {
    PATH: process.env.PATH,
    PGRST_SERVER_HOST: host,
    PGRST_ADMIN_SERVER_HOST: host,
    PGRST_DB_URI: uri.href,
    // One sentinel row makes overflow distinguishable from an exact fit.
    PGRST_DB_MAX_ROWS: String(maxRows + 1),
    PGRST_JWT_SECRET: jwtSecret,
    PGRST_DB_PRE_CONFIG: "milk_rest.configure",
    PGRST_DB_SCHEMAS: "milk_empty",
    PGRST_DB_EXTRA_SEARCH_PATH: "pg_catalog",
    PGRST_OPENAPI_MODE: "disabled",
  };
  let child: ChildProcess;
  let stopped: Promise<void>;
  let running = false;
  let closing = false;
  let supervised = false;
  let restart: NodeJS.Timeout | undefined;
  function start() {
    child = spawn(bin, [], { stdio: "ignore",
      env: { ...env, PGRST_SERVER_PORT: port, PGRST_ADMIN_SERVER_PORT: admin },
    });
    running = true;
    // A failed spawn or signal must not end the server. Close follows.
    child.on("error", () => {});
    stopped = new Promise(resolve => child.once("close", () => {
      running = false;
      // Hosts may only check health while releasing. Replace a crashed child
      // instead of leaving every app without its data until someone notices.
      if (supervised && !closing) restart = setTimeout(start, 1000);
      resolve();
    }));
  }
  start();
  async function close() {
    closing = true;
    clearTimeout(restart);
    if (!running) return;
    child.kill();
    const timeout = setTimeout(() => child.kill("SIGKILL"), 2000);
    await stopped;
    clearTimeout(timeout);
  }
  async function ready() {
    if (!running) return false;
    try {
      const response = await fetch(`http://${host}:${admin}/ready`, {
        signal: AbortSignal.timeout(1500), redirect: "error",
      });
      await response.body?.cancel();
      return response.ok && running;
    } catch {
      return false;
    }
  }
  const deadline = Date.now() + 30_000;
  let retried = false;
  while (!(await ready())) {
    // A listener can disappear between port selection and the child's bind.
    // Retry an early exit once with fresh ports, within the original timeout.
    if (!running && !retried && Date.now() < deadline) {
      retried = true;
      [port, admin] = await ports(httpPort);
      start();
      continue;
    }
    if (!running || Date.now() > deadline) {
      await close();
      throw unavailable();
    }
    await delay(100);
  }
  supervised = true;

  let refreshing: Promise<void> | undefined;
  async function refresh() {
    child.kill("SIGUSR2");
    await delay(100);
    child.kill("SIGUSR1");
    await delay(250);
  }
  async function execute(profile: string, role: string, actor: string, request: ReturnType<typeof requestFor>) {
    const prefer = request.method === "PATCH" || request.method === "DELETE"
      ? `return=representation,handling=strict,max-affected=${maxRows}`
      : "return=representation";
    const token = await new SignJWT({ role }).setProtectedHeader({ alg: "HS256" })
      .setSubject(actor).setIssuedAt().setExpirationTime("30s").sign(key);
    for (let attempt = 0; attempt < 10 && !closing; attempt++) {
      const response = await fetch(`http://${host}:${port}${request.path}`, {
        method: request.method, body: request.body, redirect: "error",
        signal: AbortSignal.timeout(10_000),
        headers: {
          Authorization: "Bearer " + token, "Content-Type": "application/json",
          "Accept-Profile": profile, "Content-Profile": profile, Prefer: prefer,
        },
      });
      const result = await readResult(response);
      if (result?.code === "PGRST124") tooManyRows();
      if (response.ok && Array.isArray(result)) {
        if (result.length > maxRows) tooManyRows();
        if (!isPortJson(result)) throw new DataError(413, "DATA_TOO_LARGE", "Database result exceeds port limits");
        return result as Record<string, unknown>[];
      }
      // Only retry definitive pre-execution cache misses. Never replay an
      // ambiguous write after a disconnect, timeout or server failure.
      if (["PGRST106", "PGRST204", "PGRST205"].includes(result?.code)) {
        await (refreshing ??= refresh().finally(() => { refreshing = undefined; }));
        continue;
      }
      if (response.status === 400) invalid();
      if (response.status === 403) throw new DataError(403, "FORBIDDEN", "Database access denied");
      throw unavailable();
    }
    throw unavailable();
  }
  return { execute, ready, close };
}

export async function safe<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof DataError) throw error;
    throw unavailable();
  }
}
