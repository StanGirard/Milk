# Organization membership

An account has one Better Auth identity. Its administrator flag, disabled
state and app permissions are independent in each organization. The v1
`Actor` and `Me` response shapes stay unchanged.

## Installation and upgrades

Run `migrate(pool)` before serving traffic. The existing transaction and
metadata advisory lock cover both the original schema and the bundled
organization migration. Existing records, including CLI tokens and
encrypted connections, belong to `default`. Set `MILK_ORGANIZATION_NAME`
before the first migration to seed the display name (for example,
`The Vibe Company`). The fallback is `Mon organisation`. Later migrations
preserve administrator edits.

Ship the organization-aware app and connector queries with this schema.
In particular, the connection upsert key is now
`(organization_id, user_id, connector)`. Connector IDs are unique within
an organization. App slugs remain globally unique.

Bootstrap the first administrator via `/api/join` as in [Workspace identity](auth.md).
Self-service signup requires an initialized installation and the literal
`MILK_SIGNUP_ENABLED=true`. Each signup creates a fresh organization with a
UUID, even when the requested name matches another organization. The account,
membership and Better Auth session commit together. Registration is limited
to 10 attempts per normalized email and 100 total per minute per process.
Better Auth's direct signup route stays disabled.

## Browser API

Use the session cookie, same-origin requests and JSON bodies. All routes
except registration require an active membership. Mutations require the
configured Origin. CLI tokens cannot enumerate or switch organizations.

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| POST | `/api/register` | `{name,email,password,organization}` | `Me` and session cookie |
| GET | `/api/organizations` | — | Active memberships |
| POST | `/api/organizations` | `{name}` | Memberships after creating and selecting a new organization |
| PATCH | `/api/organizations/:id` | `{name}` | Memberships after renaming the current organization as its admin |
| POST | `/api/organizations/:id/switch` | `{}` | Memberships after selecting an active membership |
| GET | `/api/invites` | — | Pending invitations and mail status for admins |
| DELETE | `/api/invites/:id` | `{}` | Revoke a pending invitation as an admin |
| POST | `/api/invites/accept` | `{token}` | Memberships after joining and selecting the inviting organization |

The membership response is `{current, organizations: [{id, name, isAdmin}]}`.
A Google account also receives `loginProvider: "google"`. Add `?app=<slug>`
to look up an accessible app in another membership. An optional `destination`
identifies the organization to offer in the switch dialog. This lookup
does not change the selection. Encode IDs as path segments. Reload after creating, accepting or switching.
Use `X-Milk-Organization` with the tab's last known ID on scoped requests.
A mismatch returns 403. Refresh the list without this header to recover.
The server derives the selection from the authenticated session or token.

New invitees use `/api/join`. Existing accounts sign in and accept with the
single-use token. For an email-bound invite the server checks the account
email. An invite cannot overwrite or reactivate a membership. Failed
acceptance rolls back the claim. An account disabled in all its organizations
cannot sign in. It joins another one through `/api/join`, `/api/register` or
an invitation link with Google, using its existing password or Google account.

## Server integration

After awaiting `requireActor(c)` or `requireAdmin(c)`, read
`c.get("milkOrganizationId")` and pass it to all scoped queries, including
`roleFor(slug, actor.id, organizationId)`. Ownership and explicit grants
take precedence over organization-wide viewer access. Only active members
of the app's organization qualify.

Password login and legacy sessions with no selection use the oldest active
membership. Switching affects only the current session. CLI tokens stay
pinned to the issuing organization. Disabling a member revokes sessions,
tokens and the unused invitations they issued for that organization. Their
apps keep running for other members. Until the owner is reactivated, an
administrator can [transfer or delete](publisher.md#ownership-and-deletion)
each one. Password rotation is account-wide and keeps the current selection
on the replacement cookie.

Run `node --import tsx --test tests/auth/*.test.ts apps/server/src/base/postgres.test.ts`
with native PostgreSQL available for upgrade and access tests.
