# Operating Milk

## Start on localhost

**Existing PostgreSQL 17 installation?** Follow the [migration procedure](#move-from-postgresql-17)
before starting this Compose file. It starts a separate empty cluster.

Use Linux with Git, Docker Compose v2, Bash, OpenSSL, curl, GNU coreutils
and util-linux. Use a private operator account. Access to Docker is privileged.
Keep backups and personal files outside the checkout.

```sh
git clone https://github.com/StanGirard/Milk.git
cd Milk
./ops/init
docker compose config --quiet
docker compose up -d --build --wait
curl -fsS http://localhost:3000/healthz
./ops/invite
```

Open the last command's one-time owner link in a private browser on the
host. If port 3000 is taken, use `./ops/init http://localhost:4000` and the
same port in the health check. After a first start, edit `PORT` and
`PUBLIC_ORIGIN` in `.env` instead. A new `.env` would not match the passwords
already stored in the volume.

The owner link uses `/join#token=…` so the token stays in the fragment. The
command requires an interactive terminal. Avoid screen sharing, recording, logs
and shell tracing. After enrollment remove the bootstrap token value from
`.env` in a private editor, then recreate Milk with `docker compose up -d
--force-recreate --wait milk`. Keep the original `MILK_SECRET` in separate
encrypted storage for recovery.

The initializer refuses to overwrite `.env` and creates it with mode 0600.
It generates independent random 32-byte values for both database passwords,
the server secret and the invite. Keep these out of git, images, command
arguments and support bundles. Use `config --quiet` since normal Compose
config output shows credentials. Unset conflicting shell variables before
using Compose. Changing password variables doesn't change users in an
existing PostgreSQL volume.

Only the Milk HTTP port binds to host loopback. PostgreSQL has no published
port. Compose runs `postgres:18-bookworm` with the project volume `pgdata18`
mounted at `/var/lib/postgresql`. The image manages its versioned data
directory there. This volume holds metadata, published assets, source,
revisions and application data. Keep the project name stable and never use
`down -v` on a live installation.

## Update

[Back up](#back-up) first. Metadata migrations run at startup and only go
forward, so returning to an older release means restoring that backup.

```sh
git pull --ff-only
docker compose pull --ignore-buildable
docker compose up -d --build --wait
```

The second command fetches the current PostgreSQL 18 minor release, and
Caddy with the HTTPS profile. Check readiness, sign-in and an existing app.
The Milk image pins its Node and PostgREST releases in the Dockerfile.
Base image fixes therefore arrive with `git pull`.

## HTTPS on a custom domain

Point DNS at the host and allow inbound TCP 80 and 443. For a new
installation use the following commands in a new clone, substituting your
own lowercase hostname.

```sh
./ops/init https://milk.example.org
docker compose --profile https up -d --build --wait
curl -fsS --retry 10 --retry-delay 3 --retry-all-errors https://milk.example.org/healthz
./ops/invite
```

Caddy requests its certificate after the containers start, so the first
attempts can fail. If they keep failing, read `docker compose logs caddy`.

For an existing installation edit only `PUBLIC_ORIGIN` to the new HTTPS
origin first. Use the same profile for subsequent stack operations, or add
`COMPOSE_PROFILES=https` to `.env` to include Caddy in every command. Milk also
listens on the host's loopback port 3000. Change `PORT` in `.env` before the
first start if another service uses it. Caddy persists certificate state and
forwards all requests to Milk. It has no static app directory. Keep app content
behind Milk's access controls. The Compose HTTPS profile supports public port
443 only. Use `PUBLIC_ORIGIN=https://milk.example.org` without a path or
trailing slash. The initializer accepts an explicit `:443` and removes it from
the saved origin. The local HTTP setup uses `http://localhost:3000`.

## Optional instance settings

Set these in the private Compose environment or on the Milk service and
recreate Milk after changes. Keep provider secrets out of the frontend.
The public `GET /api/options` reports four configuration flags only.
Older, invalid organization names display as `Mon organisation` until
an administrator renames them. Startup preserves the stored names.

| Setting | Purpose |
| --- | --- |
| `MILK_ORGANIZATION_NAME` | Initial display name of the existing organization during migration |
| `MILK_SIGNUP_ENABLED` | Only the exact value `true` opens registration on an initialized instance |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in. Register `/api/auth/callback/google` on the canonical origin |
| `MILK_EMAIL_FROM` | Verified sender for invitations and password recovery |
| `RESEND_API_KEY`, optional `MILK_EMAIL_ENDPOINT` | HTTPS mail provider or compatible self-hosted endpoint |
| `MILK_SMTP_HOST`, `MILK_SMTP_PORT`, `MILK_SMTP_USER`, `MILK_SMTP_PASSWORD` | Alternative SMTP relay with mandatory TLS, default port 465 |
| `MILK_DOMAINS_ENABLED`, `MILK_DOMAIN_TARGET` | Set to `true` and a public CNAME destination to enable app shortcuts |
| `MILK_DOMAIN_TARGETS` | Optional JSON mapping of alias to provider-specific CNAME, alongside `MILK_DOMAIN_TARGET` |
| `MILK_APP_DOMAIN` | Managed app suffix, without `*.`, after wildcard DNS and TLS are live |
| `MILK_PREVIOUS_ORIGIN` | Exact previous HTTPS origin during a portal move |
| `STATS_TOKEN` | Bearer token for the read-only `GET /api/stats`. Unset or empty, the endpoint always answers 401 |
| `VITE_POSTHOG_KEY` | PostHog project key for portal pageviews. Read when the image is built, so rebuild after a change |

For example, append `MILK_SIGNUP_ENABLED=true` to `.env`, then run
`docker compose up -d --wait milk`. `GET /api/options` should show
`"signup":true`.

Choose a single delivery method. Leave the unused provider settings empty.
See [Google and email](identity.md) for configuration and [app subdomains and portal moves](domains.md) for DNS proof,
ingress routing, certificates and cutover steps.

### SMTP relay with a private certificate authority

Milk always verifies the relay's certificate. A relay with a private CA
otherwise answers every send with a 503 in the portal. Save the public CA
certificate outside the checkout and trust it in `compose.override.yaml`,
which Compose loads automatically.

```yaml
services:
  milk:
    environment:
      NODE_EXTRA_CA_CERTS: /run/mail-ca.pem
    volumes:
      - /etc/milk/mail-ca.pem:/run/mail-ca.pem:ro
```

The file must be readable by UID 1000. Recreate Milk, then send yourself an
invitation. Inside a container, `localhost` is the container itself. For a relay
on the same host, use a name that resolves from the Compose network and matches
the certificate.

## Optional Crispy upstream

To enable Crispy, add `MILK_CRISPY_URL=https://crispy.example.org` to
`.env`, replacing the placeholder with a trusted HTTPS upstream. Recreate
the Milk service to apply the change. Leave the variable unset when unused.
Only the Milk service receives this setting.

## Standalone image and Railway

Build with `docker build -t milk .`. The Node 24 image runs as UID 1000.
The Node base and the official PostgREST v18.0 image are pinned by
multi-platform digest. Node starts the PostgREST binary as a private loopback
child. Publish only Node's HTTP port. The image checks compiled portal, SDK,
CLI, download, migration and registry files at build time. On SIGTERM the
server drains requests for up to 10 seconds, then stops PostgREST. Allow at
least 15 seconds before SIGKILL. `compose.yaml` and `railway.toml` set this.

Set runtime variables in the service's private configuration.

| Variable | Value |
| --- | --- |
| `PUBLIC_ORIGIN` | Canonical HTTPS origin or `http://localhost:3000` for local use |
| `DATABASE_URL` | Private PostgreSQL URI for the database owner with URL-encoded credentials. Compose constructs it from the generated hex password and database name. |
| `MILK_SECRET` | Stable independent 32-byte random secret encoded as hex |
| `MILK_BOOTSTRAP_TOKEN` | Independent random 32-byte hex invite for initial setup only |
| `POSTGREST_BIN` | Defaults to `/usr/local/bin/postgrest` in the image |
| `PORT` | Node listener, default 3000 |

### Private PostgreSQL 18 and Railway

Use a dedicated persistent PostgreSQL 18 service (tested with 18.7). Keep
the database on the private network with no public port or TCP proxy.
On Railway, use the repository Dockerfile for the separate Milk service.
Give only Milk a public domain. Set the public domain target port to match
`PORT` (3000 if explicitly configured to 3000). Leave the start command to
the image. The readiness check is `/healthz` and depends on both PostgreSQL
and the data API. Set the canonical HTTPS origin to the public domain.

Before starting Milk, provision the database from a private maintenance
session with PostgreSQL 18 tools and administrator access. Set `PGHOST`,
`PGPORT` and `PGUSER` for that service and use secure libpq authentication.
Confirm the target is a fresh cluster. Have a secret manager inject a new
independent random hex password as `MILK_DB_PASSWORD` for this session.
With tracing off, run from the checkout and stop on any error.

```sh
createdb -T template0 milk
psql -X -1 -v ON_ERROR_STOP=1 -d milk -f ops/init-db.sql
unset MILK_DB_PASSWORD
```

If the service already provides an **empty** database named `milk`, omit
`createdb`. The SQL runs once and requires a new login name. If provisioning
is managed externally, require the same owner and permissions described
below. Set Milk's private `DATABASE_URL` to use login `milk`, its password,
the private service hostname and port, and database `milk`. Keep the
administrator URI out of Milk. Compose already runs the SQL on first
initialization.

For first enrollment generate the invite locally with `ops/init` and the
canonical HTTPS origin in a private directory. Transfer the server secret
and invite through a secret manager. Use `ops/invite` there and remove the
bootstrap token from the service after signup.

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

Before maintenance, stop Milk and other writers so that nothing is written
after the copy. Substitute the current `MILK_DB_NAME` for `milk` after a
recovery.

```sh
docker compose stop milk
./ops/backup --compose milk "/secure/backups/milk-$(date -u +%Y%m%dT%H%M%SZ)"
docker compose up -d --wait milk
```

Require a successful exit. Restart Milk even if backup fails and investigate
before retiring the last good copy. The destination must be new and its parent
must exist. A directory without `SHA256SUMS` is an incomplete copy. The mode
0700 directory contains a custom-format `pg_dump`, owner name, role and
database grants SQL, and checksums. It omits cluster passwords and local
configuration. Treat all files as sensitive. Database contents include
authentication records and encrypted connection data. **Losing the original
MILK_SECRET makes encrypted connections unrecoverable.** Keep that secret
separately with access-controlled escrow.

Encrypt backups before transfer, keep an immutable off-site copy, and
monitor failures. A starting retention policy is 7 daily, 4 weekly and 12
monthly copies. Test a full isolated restore monthly and before pruning.
Adjust the schedule to your acceptable loss and recovery time.

## Scheduled off-site copy

`ops/backup-offsite` makes one backup, encrypts it with
[age](https://github.com/FiloSottile/age) and uploads it with
[rclone](https://rclone.org). Milk stays up. `pg_dump` reads a single snapshot,
and the script refuses the copy if app roles change during the dump. That can
happen when someone first publishes, first previews or deletes an app with
tables at that moment. Run it again in that case.

1. On another machine run `age-keygen -o milk-backup.key`. Store that file with
   the escrowed `MILK_SECRET`. The server only needs the public `age1…` value.
   Without the key file no copy can be read.
2. On the server install `age` and `rclone` (Debian and Ubuntu package both).
   As the operator account run `rclone config` for your storage. Give it a
   dedicated bucket and a credential that can add but not delete files. Set
   retention and object lock on the bucket. The script never deletes a copy.
3. Run it once by hand, then schedule it with `crontab -e`. Substitute the
   checkout, the public key and the remote.

   ```cron
   17 3 * * * /srv/milk/ops/backup-offsite --compose milk age1examplepublickey offsite:milk-backups
   ```

A failure exits nonzero and prints the reason, which cron mails if the host can
send mail. Otherwise append `&& curl -fsS https://monitor.example.org/milk` with
the address of a service that alerts when the daily call is missing.
Without `--compose` the script uses native PostgreSQL tools and libpq settings.

To recover, download and decrypt a copy on the isolated host, then follow
the next section with the extracted directory.

```sh
rclone copy offsite:milk-backups/milk-YYYYMMDDTHHMMSSZ.tar.age .
age -d -i milk-backup.key milk-YYYYMMDDTHHMMSSZ.tar.age | tar -xf -
```

For a database on Railway, enable the volume's
[scheduled backups](https://docs.railway.com/volumes/backups). They stay on
Railway, so also copy the database off-site from a private maintenance host.

## Restore to an isolated cluster

Use only trusted backups. Checksums detect corruption, not forgery. Restore
executes SQL with administrative rights. Use the same PostgreSQL major
version (18 for current installations) and Milk release, a new Compose
project with fresh volumes on an isolated host, and sufficient private
temporary storage for the decoded SQL. Keep traffic and writers off the destination.

1. In a new clone, at the release that made the backup, run `./ops/init` with the
   same port rules as [above](#start-on-localhost). In a private editor add
   `COMPOSE_PROJECT_NAME=milk18recovery` to `.env`, choosing an unused
   project name. Keep that name for all recovery commands. Replace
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

## Private service maintenance and recovery

For native or Railway PostgreSQL, use a private maintenance host with the
checkout, matching PostgreSQL 18 tools on PATH, secure libpq authentication
and enough private space for the backup and decoded SQL. Keep administrator
access available independently of the Milk service. The recovery operator
must be able to create databases and roles, assign owners and reproduce
original grantors. Ensure any external grant recipients already exist.

1. Stop Milk and all other writers. From a session targeting the source
   via `PGHOST`, `PGPORT` and `PGUSER`, confirm the server and database.
   Substitute the current database name and a fresh backup path.

   ```sh
   psql -X -d milk -c 'SHOW server_version'
   ./ops/backup milk /secure/backups/milk-maintenance
   ```

2. For recovery, keep traffic off. In a separate session targeting a **fresh**
   private cluster, provision the original owner with a fresh password as in
   [private setup](#private-postgresql-18-and-railway). Confirm the destination
   and restore the trusted backup under an unused name.

   ```sh
   psql -X -d milk -c 'SHOW server_version'
   ./ops/restore /secure/backups/milk-maintenance milk_recovered
   ```

3. After success set the replacement Milk service's `DATABASE_URL` to the
   new private host and `milk_recovered` using the new `milk` login password.
   Restore the original `MILK_SECRET` and origin, leave the invite unset,
   then start Milk in isolation and run the same readiness, data and access
   checks as for Compose. Switch traffic only after verification. If a
   check fails before cutover, stop the replacement and restart the original
   service against the unchanged source.

## Move from PostgreSQL 17

The old `pgdata` volume remains untouched. Starting the new Compose file
does **not** upgrade it. To stay on 17, keep the previous checkout with its
Compose file, original project name and private `.env`. Run
`docker compose up -d --wait` there with the original profile. Never rename,
copy or mount a 17 data directory as `pgdata18`.

For a deliberate logical migration, rehearse on an isolated host first.

1. In the old project stop Milk and other writers. Run
   `./ops/backup --compose milk /secure/backups/milk17` with PostgreSQL 17
   running. Substitute the actual source database name. Require success
   and keep the source offline for writes through cutover.
2. Use the [isolated restore steps](#restore-to-an-isolated-cluster) in a
   separate checkout and project with the new PostgreSQL 18 Compose file.
   For this major upgrade use the 17 logical archive as input to the 18
   tools. Start only the new PostgreSQL service before running
   `./ops/restore --compose /secure/backups/milk17 milk_recovered`.
3. Complete the restore checks before allowing writes. Preserve the old
   project and volume for rollback. Before accepting new writes, rollback
   means stopping the new project and restarting the old one. After writes
   resume, plan for reconciling changes before switching back.

## Regression checks

Run `./ops/test-install` with Docker Compose, Node, age, rclone and `script`.
It installs the current checkout as a new project, enrolls an owner, opens
signup, publishes an app, makes an encrypted copy while Milk runs, and
recovers it as a second project. It uses two random loopback ports and removes
its own containers, volumes and images.

Run `./ops/test-config` with Node, Compose v2, Caddy and util-linux `script`
on PATH. Set `COMPOSE_BIN` to the full path of a standalone Compose v2
binary if needed. Run `./ops/test-recovery` as an unprivileged user with
native PostgreSQL 18 tools (including `initdb` and `pg_ctl`), Node 24 or
22.22+, and PostgREST v18.0 on PATH or specified by `POSTGREST_BIN`.
The test uses the repository metadata migration by default or accepts its
absolute path as an argument. It uses disposable loopback-only clusters
with trust authentication. Use an isolated development sandbox.
To also exercise the logical upgrade, rerun with `PG17_BIN` set to the
PostgreSQL 17 binary directory and PostgreSQL 18 still first on PATH.
