# Operating Milk

## Start on localhost

Use a clean checkout on Linux with Docker Compose v2, Bash, OpenSSL and
GNU coreutils. Use a private operator account. Access to Docker is privileged.
Keep backups and personal files outside the checkout.

```sh
./ops/init
docker compose config --quiet
docker compose up -d --build --wait
curl -fsS http://localhost:3000/healthz
./ops/invite
```

Open the last command's one-time owner link in a private browser on the
host. It uses `/join#token=…` so the token stays in the fragment. The command
requires an interactive terminal. Avoid screen sharing, recording, logs
and shell tracing. After enrollment remove the bootstrap token value from
`.env` in a private editor, then recreate Milk with
`docker compose up -d --force-recreate --wait milk`. Keep the original
`MILK_SECRET` in separate encrypted storage for recovery.

The initializer refuses to overwrite `.env` and creates it with mode 0600.
It generates independent random 32-byte values for both database passwords,
the server secret and the invite. Keep these out of git, images, command
arguments and support bundles. Use `config --quiet` since normal Compose
config output shows credentials. Unset conflicting shell variables before
using Compose. Changing password variables doesn't change users in an
existing PostgreSQL volume.

Only the Milk HTTP port binds to host loopback. PostgreSQL 17 stores metadata,
published assets, source, revisions and application data in the `pgdata`
volume. Keep the Compose project name stable across restarts and upgrades.
Never use `down -v` on a live installation. Back up before upgrading, run
`docker compose up -d --build --wait` and check readiness and sign-in.

## HTTPS on a custom domain

Point DNS at the host and allow inbound TCP 80 and 443. For a new installation
use the following commands, substituting your own lowercase hostname.

```sh
./ops/init https://milk.example.org
docker compose --profile https up -d --build --wait
curl -fsS https://milk.example.org/healthz
./ops/invite
```

For an existing installation edit only `PUBLIC_ORIGIN` to the new HTTPS
origin first. Use the same profile for subsequent stack operations. Caddy
persists certificate state and forwards all requests to Milk. It has no
static app directory. Keep app content behind Milk's access controls.
The Compose HTTPS profile supports public port 443 only. Use
`PUBLIC_ORIGIN=https://milk.example.org` without a path or trailing slash.
The initializer accepts an explicit `:443` and removes it from the saved
origin. The local HTTP setup uses `http://localhost:3000`.

## Optional Crispy upstream

To enable Crispy, add `MILK_CRISPY_URL=https://crispy.example.org` to
`.env`, replacing the placeholder with a trusted HTTPS upstream. Recreate
the Milk service to apply the change. Leave the variable unset when unused.
Only the Milk service receives this setting.

## Standalone image and Railway

Build with `docker build -t milk .`. The Node 24 image runs as UID 1000.
The official PostgREST v18.0 image is pinned by multi-platform digest.
Node starts its binary as a private loopback child. Publish only Node's
HTTP port. The image checks compiled portal, SDK, CLI, download, migration
and registry files at build time.

Set runtime variables in the service's private configuration.

| Variable | Value |
| --- | --- |
| `PUBLIC_ORIGIN` | Canonical HTTPS origin or `http://localhost:3000` for local use |
| `DATABASE_URL` | Private PostgreSQL URI for the database owner with URL-encoded credentials. Compose constructs it from the generated hex password and database name. |
| `MILK_SECRET` | Stable independent 32-byte random secret encoded as hex |
| `MILK_BOOTSTRAP_TOKEN` | Independent random 32-byte hex invite for initial setup only |
| `POSTGREST_BIN` | Defaults to `/usr/local/bin/postgrest` in the image |
| `PORT` | Node listener, default 3000 |

On Railway use the repository Dockerfile and a persistent PostgreSQL service.
Use the private database address. Set the public domain target port to match
`PORT` (3000 if explicitly configured to 3000). Leave the start command to
the image. The readiness check is `/healthz` and depends on both PostgreSQL
and the data API. Set the canonical HTTPS origin to the public domain.
Generate the invite locally with `ops/init` in a private directory and
transfer the required values through a secret manager. Use `ops/invite`
there and remove the bootstrap token from the service after signup.

## Database permissions

Use a dedicated cluster. The application login owns its database and needs
`LOGIN CREATEROLE NOSUPERUSER NOBYPASSRLS` to migrate and provision data
roles. Compose initializes it as `milk` and revokes public database access.
Reserve the separate PostgreSQL administrator for setup and recovery.

* The private login `milk_authenticator` needs `LOGIN NOINHERIT` and
  `GRANT CONNECT ON DATABASE milk TO milk_authenticator` (use the actual
  database name). It must have no direct access to metadata or app tables.
* Each provisioned environment has a distinct unprivileged `NOLOGIN` role
  recorded in `milk.environments.role_name`. Grant only its own schema usage
  and required object privileges. Keep row security policies in place.
* On PostgreSQL 16+ the owner needs `ADMIN TRUE` on the roles it creates to
  manage them, including rotating the private login password. This doesn't
  require inheriting those roles. For each data role use the equivalent of
  `GRANT env_role TO milk_authenticator WITH ADMIN FALSE, INHERIT FALSE, SET TRUE`.
  On PostgreSQL 15 use `GRANT env_role TO milk_authenticator` with the
  login's `NOINHERIT`. Never grant the owner to the private login.

## Back up

Schedule a quiet window. Stop Milk and other writers before the backup to
keep cluster memberships in sync with the database snapshot. Substitute
the current `MILK_DB_NAME` for `milk` after a recovery.

```sh
docker compose stop milk
./ops/backup --compose milk "/secure/backups/milk-$(date -u +%Y%m%dT%H%M%SZ)"
docker compose up -d --wait milk
```

Require a successful exit. Restart Milk even if backup fails and investigate
before retiring the last good copy. The destination must be new and its
parent must exist. The mode 0700 directory contains a custom-format
`pg_dump`, owner name, role and database grants SQL, and checksums. It omits
cluster passwords and local configuration. Treat all files as sensitive.
Database contents include authentication records and encrypted connection
data. **Losing the original MILK_SECRET makes encrypted connections
unrecoverable.** Keep that secret separately with access-controlled escrow.

Encrypt backups before transfer, keep an immutable off-site copy, and
monitor failures. A starting retention policy is 7 daily, 4 weekly and 12
monthly copies. Test a full isolated restore monthly and before pruning.
Adjust the schedule to your acceptable loss and recovery time.

## Restore to an isolated cluster

Use only trusted backups. Checksums detect corruption, not forgery. Restore
executes SQL with administrative rights. Use the same PostgreSQL major
version and Milk release, a new Compose project with fresh volumes on an
isolated host, and sufficient private temporary storage for the decoded
SQL. Keep traffic and writers off the destination.

1. Run `./ops/init` in the new checkout. Use a private editor to replace
   `MILK_SECRET` with the escrowed original. Clear the bootstrap token.
   Keep the new database passwords. Start **only** PostgreSQL.
2. Restore under a new name. Even an empty existing database is refused.

   ```sh
   docker compose up -d --wait postgres
   ./ops/restore --compose /secure/backups/milk-YYYYMMDDTHHMMSSZ milk_recovered
   ```

3. Set `MILK_DB_NAME=milk_recovered` and the correct `PUBLIC_ORIGIN` in
   `.env`. Start Milk with `docker compose up -d --build --wait milk`.
   Check `/healthz`, owner login, an existing app and its records, denied
   access for a nonmember, and a stored connection before switching traffic.
   Keep the original stopped cluster intact for rollback. Avoid split writes.

The restore decodes the archive before creating a database from `template0`.
It replays role definitions, memberships, database grants, schemas, ownership,
policies, table grants and data in one transaction. The private login is
recreated without a password when present. Milk must rotate its password
at startup. Existing provisioned roles cause a failure. A failed transaction
can leave a new empty database for inspection. Retry in a fresh environment.

For native PostgreSQL omit `--compose`. Use matching PostgreSQL utilities
on PATH, libpq connection settings (`PGHOST`, `PGPORT`, `PGUSER`) and secure
client authentication. Pre-create the original owner login with a new
password on the destination. Restore as an administrator able to create
databases and roles, assign owners and reproduce original grantors. Ensure
any external grant recipients already exist. Point `DATABASE_URL` to the
new database only after recovery succeeds.

## Regression checks

Run `./ops/test-config` with Node, Compose v2, Caddy and util-linux `script` on PATH. Run
`./ops/test-recovery` as an unprivileged user with native PostgreSQL tools
(including `initdb` and `pg_ctl`), Node 24 or 22.22+, and PostgREST v18.0
on PATH or specified by `POSTGREST_BIN`. The test uses the repository metadata
migration by default or accepts its absolute path as an argument. It uses disposable loopback-only
clusters with trust authentication. Use an isolated development sandbox.
