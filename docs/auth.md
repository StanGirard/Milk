# Workspace identity

After `migrate(pool)`, import from `apps/server/src/auth/index.js`.

```ts
const auth = createAuth({ pool, publicOrigin, secret, bootstrapToken })
const { requireActor, requireAdmin, roleFor } = auth
// Pass these functions to route modules via their dependencies.
auth.register(app)
```

Alternatively, `registerAuth(app, options)` mounts and returns the provider.
Both guards take a Hono Context and resolve to a core Actor or throw an
HTTPException. Preserve the exception response in the error boundary.
`await roleFor(slug, actor.id)` returns the current Role or null. Only use
an authenticated ID. Workspace admin never implies an app role. Publisher
owns the inventory and app read routes.

Use PUBLIC_ORIGIN (HTTPS or HTTP localhost), MILK_SECRET (stable random
secret of at least 32 characters) and optional MILK_BOOTSTRAP_TOKEN. Give
the first administrator a high-entropy single-use token out of band via
`/join#token=…`. Read and clear the fragment in the portal, then POST the
token in JSON. Remove the setting after bootstrap. A workspace with any
members ignores it, even across restarts or rotation.

An admin can issue an invitation (optionally bound to an email) for 24 hours.
Use the returned token in the same fragment format. No email is sent.
After the member joins, an app owner can list active members and grant
viewer or editor by ID. The owner is fixed.

Browser mutations require an exact Origin match. CLI clients send only
Authorization Bearer, without cookies. Token management requires a browser
session. CLI tokens expire after 30 days. Save newly issued secrets immediately,
as the API never lists them again.

Login and join have separate in-memory limits per server process. Each
accepts up to 10 attempts per normalized email and 100 total per minute.
Disabling a member invalidates their browser sessions and CLI tokens.
Re-enabling requires a fresh login. Existing app grants remain in storage.

Run `node --import tsx --test tests/auth/auth.test.ts` from the root after
`npm ci`. It starts HTTP listeners on loopback and a disposable PostgreSQL
cluster on a private socket, then shuts them down. It needs native initdb
and pg_ctl (on PATH or via pg_config) and an unprivileged OS account.
