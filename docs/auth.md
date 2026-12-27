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
`await roleFor(slug, actor.id, c.get("milkOrganizationId"))` returns the current Role or null. Only use
an authenticated ID. Workspace admin never implies an app role. Publisher
owns the inventory and app read routes.

Use PUBLIC_ORIGIN (HTTPS or HTTP localhost), MILK_SECRET (stable random
secret of at least 32 characters) and optional MILK_BOOTSTRAP_TOKEN. Give
the first administrator a high-entropy single-use token out of band via
`/join#token=…`. Read and clear the fragment in the portal, then POST the
token in JSON. Remove the setting after bootstrap. A workspace with any
members ignores it, even across restarts or rotation.

An admin can issue an invitation (optionally bound to an email) for 24 hours.
Use the returned token in the same fragment format. The issuing admin
can also request [email delivery](identity.md). The team page lists pending
invitations and lets an admin revoke them without revealing their tokens.
For self-service registration or Google sign-in see [Organizations](organizations.md)
and [Identity](identity.md).
After the member joins, an app owner can list active members and grant
viewer or editor by ID. The owner is fixed.

Browser mutations require an exact Origin match. CLI clients send only
Authorization Bearer, without cookies. Token management requires a browser
session. CLI tokens expire after 30 days. Save newly issued secrets immediately,
as the API never lists them again.

In **Mon compte**, select **Changer mon mot de passe**. Enter the current
password and confirm a different new password (8–128 characters) twice.
Only the current and new passwords go to `POST /api/password`. A matching
Origin and an active browser session are required. An incorrect current
password returns `400 invalid_current_password` and leaves the session open.

Better Auth verifies the current password and replaces all sessions with
one new cookie for this browser. The password update, session rotation
and CLI token revocations share a PostgreSQL transaction. On other devices,
sign in again. For each terminal, create a new token in **Jetons CLI** and
run `milk login <origin>` again.

Login, join and password changes have separate in-memory limits per server
process. Each accepts up to 10 attempts per minute for one normalized email
(login and join) or member (password changes). Everyone shares 100 logins
and password changes, and 1,000 joins, password reset requests and Google
sign-in starts. Milk does not trust forwarded client addresses, so anyone
can use up the login attempts of an address or the shared total. A browser
that signed in to the account in the past year keeps a separate allowance
through the `milk-known` cookie, which only `/api/login` receives. Limit
`/api/login` per client address on the proxy to protect first sign-ins.
Disabling a member invalidates their browser sessions, CLI tokens and
unused invitations in that organization.
Re-enabling requires a fresh login. Existing app grants remain in storage.

With delivery configured, password accounts can also request a reset.
Links expire after 15 minutes. A successful reset signs out all devices and
revokes CLI tokens and unused reset links for this user in all organizations.
Google accounts use their provider for recovery.

Run `node --import tsx --test tests/auth/*.test.ts tests/identity/*.test.ts` from the root after
`npm ci`. It starts HTTP listeners on loopback and a disposable PostgreSQL
cluster on a private socket, then shuts them down. It needs native initdb
and pg_ctl (on PATH or via pg_config) and an unprivileged OS account.

After `npm run build`, run `node --import tsx --test apps/control/tests/account.browser.ts`
with Playwright Chromium installed to exercise the built portal with real
auth routes and a disposable database on desktop and mobile.
