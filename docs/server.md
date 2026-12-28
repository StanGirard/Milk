# Running the Milk server

Use Node 22.22+ (22.x) or 24 and PostgREST v18. Run from the repository
root with the deployment database owner from [operations](operations.md).
Build with `npm ci` and `npm run build`, supply settings through the process
environment, then use `npm start`. The server needs the built `dist/` tree,
production dependencies and `apps/server/migrations/`.

| Setting | Meaning |
| --- | --- |
| PUBLIC_ORIGIN | Canonical HTTPS origin, or HTTP localhost for development, including any non-default port. Omit the trailing slash. |
| PORT | Node listener port, default 3000. Node uses its default dual-stack listener where supported. |
| DATABASE_URL | PostgreSQL URI with host, database and owner username. URL-encode credentials. Use a dedicated cluster. |
| MILK_SECRET | Stable independent random secret of at least 32 characters. Generate 32 random bytes encoded as hex and keep it across restarts, restores and rolling handovers. |
| MILK_BOOTSTRAP_TOKEN | Independent random 32-byte hex invitation for the first administrator. Unset or empty disables bootstrap. |
| POSTGREST_BIN | Path to the private PostgREST binary, default `postgrest` on PATH. |
| MILK_CRISPY_URL | Optional approved public HTTPS MCP endpoint. Omit to disable live Crispy connections. |

Deliver the first [invitation](auth.md) privately using the portal's
`/join#token=…` fragment. Remove the bootstrap setting after use. Only
workspace admins can issue subsequent invitations. Access to individual
apps requires ownership or a grant.

The server migrates metadata and starts [private PostgREST](data.md) before
listening. If the private process exits before readiness, Milk tries once
more with fresh ports within the 30-second startup deadline. Startup errors
identify the failed phase without printing the underlying exception.
Forward public traffic to Node only. Preserve the canonical Host
including its port and terminate public TLS at the proxy. Forwarded headers
never select the public origin. Only GET and HEAD on `/healthz` accept an
internal Host. Expect 200 when a database query and PostgREST readiness both
succeed, otherwise 503 or a connection failure during startup. Once started,
the server replaces a PostgREST child that exits, and `/healthz` returns 503
until the new one is ready. Compose does not restart an unhealthy container,
so monitor `/healthz` and restart the service if the 503 lasts. SIGTERM stops
accepting requests, drains HTTP for up to ten seconds, then stops PostgREST
and closes the pool. Allow at least 15 seconds before SIGKILL.

Do not log sensitive paths, headers or bodies at proxies. In particular,
`/_milk/` URLs carry short-lived asset capabilities. Only these assets and
`/sdk.js` support credentialless cross-origin loads. The [runtime](runtime.md)
also serves the portal, CLI download and generated `/r/` items. The composed
server serves the gallery at `/registry/` from the public files copied from
`examples/registry` into `dist/web/registry` by the build.

Browser API mutations require an exact Origin. CLI bearer requests must omit
both Origin and cookies. Allow the [publisher](publisher.md) to stream up to
44 MiB. Runtime calls accept up to 21 MiB for the request envelope including
two fields of up to 10 MiB each. Other control requests have a 64 KiB ceiling.
Individual routes enforce their own narrower limits.

## Isolated smoke test

Run as an unprivileged user with native PostgreSQL 15–18 tools, PostgREST
v18 on PATH and Playwright Chromium available. From the root run

```sh
npm ci
npm run check
npm run build
node --test scripts/smoke.mjs
```

To run the same test against a built image on Linux, copy its `dist/` first.
The container shares the host network and must exit cleanly on SIGTERM.

```sh
docker build -t milk:local .
rm -rf dist
container=$(docker create milk:local)
docker cp "$container:/milk/dist" dist
docker rm "$container"
MILK_IMAGE=milk:local node --test scripts/smoke.mjs
```

The test takes no deployment URL. It creates a temporary local PostgreSQL
cluster with a private socket and SCRAM on loopback, initializes a dedicated
owner, generates credentials and starts the built server on an ephemeral
port. It ignores deployment settings and existing CLI configuration.
It exercises Chromium login, the sandboxed SDK and gallery, CLI publication,
personal rows, sharing, synthetic [preview connections](connections.md),
promotion, rollback, revocation, password rotation and persistence after
restarting without the bootstrap setting. It stops the database to verify
readiness failure and cleans up the processes and temporary files.
