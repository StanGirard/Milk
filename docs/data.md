# Private data service

The server entry point imports `startData`, `provisionDatabase` and the
`DataService` type from `apps/server/src/data/index.js`. Run one production replica
per dedicated database cluster, allowing brief readiness overlap. Use the database owner from
[operations](operations.md) for the pool and its matching PostgreSQL URI.
The owner needs CREATEROLE, ownership of the database and its objects, and
permission to create roles with the required memberships.

```ts
await migrate(pool);
const data = await startData({ pool, databaseUrl, postgrestBin, secret: milkSecret });
const rows = await data.query({
  actorId: actor.id, appId, environment: "production", revisionId,
  query: { table: "notes", action: "select", columns: "id, body" },
});
```

- `postgrestBin` is optional and defaults to `POSTGREST_BIN` or `postgrest`.
  Use PostgREST v18. Startup waits up to 30 seconds for its private readiness
  endpoint, including on a fresh metadata database. Combine
  `await data.ready()` with the server's own database health check. On
  shutdown call `await data.close()` before closing the pool. A child that
  exits is replaced after one second. Until it is ready, queries return 503
  and are never replayed.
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

## Readiness handover

Pass the validated `MILK_SECRET` string unchanged as `secret` in production.
The optional argument accepts a string of at least 32 UTF-8 bytes. Follow
the stronger random generation requirements in [operations](operations.md).
Omit it only for standalone or test instances with an isolated database.
Omission generates a new random database password on each start.

Node HKDF-SHA-256 derives a 32-byte password for `milk_authenticator` from
the installation secret with salt `milk` and the dedicated context
`postgres/milk_authenticator/password/v1`. Each startup sets the same hex
password, including after restore. The child receives the derived login and
a fresh, independent random JWT signing key. The installation secret and
database owner's password stay in the parent.

Keep the same installation secret on both processes during a rolling
handover. Start the candidate, wait for readiness, switch traffic and close
the retiring service. If the candidate fails, the serving process can still
open fresh database connections. For the first transition from an ephemeral
login or a change of installation secret, schedule a non-overlapping cutover.
Changing the secret also affects encrypted connections. See the recovery
guidance in [operations](operations.md).

## Publishing

Start the service before accepting publishes. While holding the app lock,
store the immutable revision and use the same transaction client for
`provisionDatabase(client, { appId, environment, revisionId, actorId, schema, seed })`
as defined by `ProvisionDatabase`. Pass the validated schema from the
revision and only synthetic fixtures. The publisher owns commit and rollback.
Skip provisioning entirely when the selected manifest has no database,
including when disabling a previously enabled service. Keep the stored
environment intact. The live revision check rejects stale requests and the
manifest check denies database access for the disabled revision.

Each preview revision gets its own schema and role. Only the first creation
of a preview can seed rows, attributed to the preview author. Production
ignores seed rows. Promotions use the production environment. Call the
same provisioner on rollback with the previously activated revision ID
and its exact historical schema to reset grants.

For each production transition, hold the app lock and append exactly one
activation at the previous version plus one. Provisioning, appending the
activation and moving the live pointer may occur in any order in that
transaction. The provisioner reads the previous activation from the log.
If the newest entry already names the incoming production revision, it
steps back one version. Only earlier activations qualify a revision for
rollback. An existing production environment without a predecessor fails
closed with 409. A disabled predecessor imposes no required fields when
re-enabling, but installed types and visibility remain protected.

The production definition records every installed table and column.
New previews and promotions must preserve the active revision's tables
and columns. After rollback they can omit fields added in a later release.
A preview gets just its declared schema. Promotion retains the union of
installed and declared fields in production. Reusing a hidden name with
a different column type or table visibility returns 409. Grants and
projections follow the active revision, including for wildcard reads and
mutation results.

The publisher transaction sends config and schema notifications on commit.
The private configuration function exposes only generated data schema names
and an empty startup schema. A cache miss can trigger a shared refresh and
bounded retry. The service never retries ambiguous write failures.

Deleting an app calls `dropDatabase(client, appId)` from
`apps/server/src/data/drop.ts` on the publisher's locked transaction. It drops
every schema and role recorded for that app, removes the rows and sends the
same notifications. Role memberships go with the role. The next service start
rejects roles missing from `milk.environments`, so never remove these rows or
objects separately by hand.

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

## Query limits

Runtime and Studio use the same limits. The port's 10 MiB JSON input
budget still applies. The data service also enforces these limits and
reports a status of 413 with the indicated error code.

| Limit | Error code | Behavior |
| --- | --- | --- |
| 8,192 bytes | `QUERY_TOO_LARGE` | Applies to the supplied column list and the complete encoded REST path and query string. Includes the expanded projection, all equality filters and bulk column names. Rejected before the request is sent. |
| 1,000 rows | `TOO_MANY_ROWS` | Per select, insert batch, update or delete. No partial result or partial mutation on row overflow. |
| 10 MiB | `DATA_TOO_LARGE` | Maximum PostgREST response body in bytes before JSON parsing, plus the compact UTF-8 port limit on returned rows. |

Percent encoding can expand text and JSON filters. For large values, use
an equality filter on the generated ID. Narrow the projection or filters
when a result is too large. PostgREST can return one extra row to detect
select overflow. Insert batch size is checked before sending, and strict
`max-affected` rejects oversized updates and deletes transactionally.
The server cancels oversized response streams. A write can already have
committed when its response exceeds the byte budget. Check the affected
rows before retrying.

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
It tests overlapping processes, a failed candidate and fresh SCRAM connections
from the surviving child. It also exercises a role-aware backup and
restore into a new database. No hosted database or deployment URI is used.
