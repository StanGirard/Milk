# Private data service

The server entry point imports `startData`, `provisionDatabase` and the
`DataService` type from `apps/server/src/data/index.js`. Run one instance
per dedicated database cluster. Use the database owner from
[operations](operations.md) for the pool and its matching PostgreSQL URI.
The owner needs CREATEROLE, ownership of the database and its objects, and
permission to create roles with the required memberships.

```ts
await migrate(pool);
const data = await startData({ pool, databaseUrl, postgrestBin });
const rows = await data.query({
  actorId: actor.id, appId, environment: "production", revisionId,
  query: { table: "notes", action: "select", columns: "id, body" },
});
```

- `postgrestBin` is optional and defaults to `POSTGREST_BIN` or `postgrest`.
  Use PostgREST v18. Startup waits up to 30 seconds for its private readiness
  endpoint, including on a fresh metadata database. Combine
  `await data.ready()` with the server's own database health check. On
  shutdown call `await data.close()` before closing the pool. Restart the
  process after a child failure. Each start rotates the private login
  password and generates a new JWT key, so avoid overlapping instances.
- Pass `data.query` directly to runtime and Studio. It accepts a
  `DataRequest` containing the four trusted context fields above and a core
  `DbQuery`. It returns a promise of rows, including an empty array for no
  matches. Map `DataError.status`, `.code` and `.message` to the contract
  error envelope. Keep underlying SQL, connection and child errors private.
- Authenticate and authorize each call. Derive app ID, production or preview
  environment, actor and revision on the server. Studio requires owner or
  editor access and uses a select query. The service rechecks workspace and
  app membership, the live pointer or exact preview, and the selected
  revision's manifest. It reads the schema at the declared path in the
  stored base64 source tree. A missing database yields 404.

## Publishing

Start the service before accepting publishes. While holding the app lock,
store the immutable revision and use the same transaction client for
`provisionDatabase(client, { appId, environment, revisionId, actorId, schema, seed })`
as defined by `ProvisionDatabase`. Pass the validated schema from the
revision and only synthetic fixtures. The publisher owns commit and rollback.
For an app without a database, omit provisioning. Reject removal of an
existing database in new revisions at the publisher boundary.

Each preview revision gets its own schema and role. Only the first creation
of a preview can seed rows, attributed to the preview author. Production
ignores seed rows. Promotions use the production environment. Call the
same provisioner on rollback with the historical schema to reset grants.
The production definition records all installed tables and columns. New
revisions must preserve these names, types and visibility. Rollback keeps
the physical data, restricts grants and projects only the active fields,
including for wildcard reads and mutation results.

The publisher transaction sends config and schema notifications on commit.
The private configuration function exposes only generated data schema names
and an empty startup schema. A cache miss can trigger a shared refresh and
bounded retry. The service never retries ambiguous write failures.

## Access model

Both PostgREST listeners bind to IPv4 loopback. Never proxy either listener.
Only `milk_authenticator` logs in to PostgreSQL for REST, with explicit
CONNECT and NOINHERIT. Membership permits switching into each NOLOGIN
environment role. The owner retains the admin rights required for role
management on PostgreSQL 16 and later. See [operations](operations.md)
for the paired role export and database dump required for recovery.

Each REST call carries a short-lived signed role and actor subject and
fixed profile headers. Roles have schema usage and column grants. PostgreSQL
generates `id`, `user_id` and `created_at`. Personal row policies restrict
reads and writes to the subject. Members can edit team rows without
changing their attribution. Select supports comma-separated fields or
`*`. Update and delete require equality filters. Values and filters must
match the schema. SQL expressions, system columns and PostgREST control
parameters are unavailable to apps.

## SDK row and write types

On full rows, `id`, `user_id` and `created_at` are required, non-null strings
(UUID, actor ID and timestamp respectively). Omit them from insert and update
types. Supplying any of them, even as null, is rejected. They are selectable
and filterable. A projection returns only the selected keys.

Manifest columns are required keys on full rows and their values are nullable.
Map `text` to `string | null`, `number` to `number | null`, `boolean` to
`boolean | null` and `json` to a JSON value including null. There is no
generated `user` object. A column named `user` follows its manifest type.

Each insert or update object must provide at least one manifest column.
Individual fields may be omitted. Omitted fields default to null on insert
and retain their values on update. Explicit null clears a field.

## Verification

Run `node --import tsx --test tests/data/service.test.ts` after `npm ci`.
Use an unprivileged OS account, PostgREST 18 and matching PostgreSQL 15–18
server and client binaries on PATH. The suite starts disposable local
clusters, uses the deployment initialization script, restricts trust to
private Unix sockets and uses SCRAM for loopback REST database connections.
It exercises the actual service before and after a role-aware backup and
restore into a new database. No hosted database or deployment URI is used.
