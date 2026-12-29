# App services

A manifest describes what the app uses. **Studio → Services** connects the
providers for this app. An owner signs in through the browser to configure
them. The server encrypts the keys with the installation secret. It binds
per-app credentials to the organization, app, owner and settings. A shared
Resend key is bound to the organization and sender, and the app stores
an encrypted reference. Keep the installation
secret in a separate backup. Transferring an app disconnects the previous
owner’s keys and pauses schedules.

Creating a draft from Studio reuses the active sources and built files.
Choose a current preview as the starting point to combine multiple changes
before publication. Adding a service updates `milk.yaml`. The app still needs
to call the SDK where the service is useful. Every draft gets its own database
and file area. No mail is delivered and no schedules run from a preview.
Publishing drops test files and leaves production data intact.

## Public variables, secret values and actions

Open **Variables et secrets → Ajouter une variable** for a value your app
users may read, such as a site title. Choose the project or organization.
An administrator can share a variable with specific projects or all current
and future projects. A project value wins over an inherited one. Set a separate preview
value to keep previews independent. `await milk.env.get("SITE_TITLE")`
returns a string or `null`. Public variables are never a place for API keys.

Choose **Variables et secrets → Ajouter un secret** to save an organization credential
as an administrator, or **Studio → Variables et secrets → Ajouter un secret** for a
private project key. Check **Disponible pour** before saving. Choose a name
like `CRM_API_KEY` and enter the key in Milk. S3 uses a pair of keys.
The name, destination, last update and linked connections remain visible to
the manager of that scope. Nobody can read the stored value from the UI,
SDK, agent API, CLI or checkout. Two scopes can have the same name.
A private credential is removed on ownership transfer.

1. Click **Utiliser** beside the saved secret or start from **Connexions →
   Ajouter une connexion**. Pick a scope and a service. A custom API can
   also start with **Enregistrer la clé**. Only a name and a value are
   required. The saved key cannot make calls until configured.
2. Select the saved credential under **Utiliser un secret enregistré**.
   You can also enter a one-off key instead. Check the destination. The
   first verification reserves a saved credential for this destination.
3. For a custom API, set an HTTPS origin and auth header. With **Domaine
   entier**, code selects a path, e.g.
   `await milk.api.call("metrics", {path: "/v1/stats", query: {page: 1}})`.
   **Limiter par endpoint** fixes the method, path and allowed fields for
   each action. For example, expose GET /v1/orders as `commandes` with
   a `page` field. A GraphQL endpoint can accept many operations. Use a
   read-only provider token for scheduled reports. POST
   accepts JSON and can change external state. Slack permits plain text
   on a fixed channel. Invite the bot to the channel. The initial check
   verifies bot authentication. Channel permissions are checked on send.
4. In a project declare the exact action names in `services.api`. Team API
   actions also need approval for this specific project in **Connexions**.
   An organization administrator can approve the balance without approving
   payouts. Apps use actions, never the underlying credential. A personal
   MCP connection stays separate from a shared service account.
5. Call `await milk.api.call("commandes", {page: 1})`. For Slack, use
   `await milk.api.call("slack_alerte", {text: "Rapport prêt"})`. Add synthetic
   responses to the `$api` object in `milk/fixtures.json`. During development
   and preview these actions make no external requests. Provide public
   fallback strings in `$env`. No keys belong in the repository or fixtures.

A saved secret is linked by ID. Replace it in **Variables et secrets** once for all linked
connections. Milk checks known provider operations before saving, including
the selected Stripe reads, Slack bot identity, Resend domains where available
and temporary object operations for S3. Custom routes and MCP tools are never
invoked merely to check a key. Confirming a switch of Slack workspace or Stripe
key mode revokes shared grants. A Stripe key's mode cannot identify its merchant.
Detach or replace dependent connections before deleting a secret. Also revoke
discarded keys with their issuer.

`milk integrations --json` and the MCP tool `list_integrations` describe the
available team actions. `get_app` also provides safe app-specific metadata.
The agent can prepare a draft before an administrator connects a service.
App users must be organization members to execute an API action. Guests and
control-plane bearer tokens cannot invoke these actions.

## Check the active services

`await milk.services.status()` returns the capabilities of the current
viewer and revision. Use them to decide which actions to show. It returns
no email address, provider endpoint, key or bucket name.

| Field | Values |
| --- | --- |
| `environment` | `development` for `milk dev`, `preview` or `production` |
| `email` | `off`, `simulated` for a local app or draft with email declared, `members` or `any` |
| `storage` | `off`, `personal` or `team` |

A guest always sees email as `off`. A successful status request does not
reserve quota or guarantee provider availability. Handle failures when
the user acts. [Comptoir](../examples/comptoir/web/report.js) shows how
to preview a fixed set of totals, send it on an explicit click and reuse
the same idempotency key on retry.

## Project access to shared services

In **Connexions**, create a sender or bucket and select the projects whose
owners may use it. A new selection starts empty. **Tous les projets** includes
future projects. Existing organization-wide resources keep this setting.
A project owner connects the authorized resource in **Studio → Services**.

Use **Accès des projets** to review linked projects and make changes.
Removing a linked project immediately disconnects the service, including
the guest sessions that rely on a removed sender. S3 objects stay in the
original bucket. Restoring access lets the owner reconnect explicitly.
Transferring ownership clears project-specific grants. Previously dispatched
requests can still complete.

## Resend

Declare `email: true` under `services`. Choose an existing team sender or use a
separate Resend API key in **Studio → Services**.

**Team senders.** In **Connexions → E-mails**, an administrator
can set up to 20 addresses for the organization. Choose a sending domain,
local part, display name and recipient policy. Owners of authorized
projects can select the address. They cannot change its identity,
broaden its audience or read the key. A team sender defaults to app members
only. Allow all addresses explicitly to enable external recipients and
guest sign-in links. Every linked app shares a limit of 500 attempts per
rolling day. Administrators can see how many apps use each sender and how
much of the daily allowance is used. **Remplacer la clé** rotates it without
changing the linked apps. **Retirer** disconnects them and invalidates their
guest links and sessions. Adding the address again requires a fresh opt-in.

**Per-app sender.** Provide a key, choose a verified sending domain and enter
the local part and display name. Changing to a team sender replaces the
app-specific credential. Disconnecting an app leaves the team sender intact.
A [sending-only key](https://resend.com/docs/dashboard/api-keys/permissions)
limits permissions. Enter the domain manually with this type of key and
use **M’envoyer un test** to check the sender. A full key lets Studio
[list verified domains](https://resend.com/docs/api-reference/domains/list-domains).
The key is never part of a deployment, agent response or browser SDK call.
Resend's [error reference](https://resend.com/docs/api-reference/errors)
distinguishes a sending-only key from an inactive one. Milk permits manual
entry for the former and rejects an inactive or suspended key.

```js
const user = await milk.auth.getUser();
const receipt = await milk.email.send({
  to: user.email,
  subject: "Votre rapport",
  text: "Le rapport est disponible dans Milk.",
  idempotencyKey: "reports/" + report.id,
});
status.textContent = receipt.simulated ? "Envoi simulé" : "Envoi accepté";
```

The owner test goes to the owner's Milk address. Normal sends default in Studio
to active app members. **Toute adresse** allows every app member to initiate
external delivery. Review the code and access list before selecting it.
Resend acceptance does not guarantee delivery. Milk supports a single recipient,
a plain-text body of up to 30,000 characters, and 10 attempts per minute per
member and 500 per app in a rolling day. Requests over the limit return
`EMAIL_QUOTA`. Resend may have additional limits. Milk reports provider
rate limits as `RESEND_LIMIT`, daily quotas as `RESEND_DAILY_LIMIT` and
monthly quotas as `RESEND_MONTHLY_LIMIT`. Never schedule a retry loop for
a quota or an invalid sender.

Reuse one key per logical message per actor. Repeating an accepted request
returns the same receipt. Changing its contents returns `IDEMPOTENCY_CONFLICT`.
For a pending request, wait at least 30 seconds. On retry the provider receives
the same [idempotency key](https://resend.com/docs/dashboard/emails/idempotency-keys).
Milk refuses to retry a failed or uncertain send after 23 hours. Check the
provider log before initiating a fresh send. Milk stores timestamps, status
and digests, with no plaintext message or recipient in the event table.

### Guest access

In **Studio → Accès**, authorize individual addresses to sign into one
published app via [single-use links](identity.md#invités-dune-seule-application).
The owner can do this with a connected sender independently of `email: true`.
Guest sessions can access team rows and files, plus their own personal data.
Functions that send mail or call a connector return `FORBIDDEN` for guests.
Handle these errors when sharing with people outside the organization.

## Files and images

```yaml
services:
  storage:
    visibility: personal
```

Set `visibility` to `team` to share new files with all app members. Existing
files keep their original visibility. A release only sees its own visibility
class. The owner can remove any team file. Only the uploader can access or
remove a personal file.

```js
const file = await milk.storage.upload(input.files[0]);
photo.src = await milk.storage.image(file.id);
const first = await milk.storage.list({ limit: 20, imagesOnly: true });
const next = first.length === 20
  ? await milk.storage.list({ limit: 20, imagesOnly: true, before: first.at(-1).id })
  : [];
const blob = await milk.storage.download(file.id);
await milk.storage.remove(file.id);
```

Methods reject with a MilkError. Store the file ID and fetch images only when
visible. The SDK returns an image data URL that the sandbox can display.
Metadata contains id, name, size in bytes, MIME type and createdAt. Lists return
the newest files first, 30 by default and up to 100. Upload a File or a Blob
with a second name argument. Supported MIME types cover JPEG, PNG, GIF, WebP,
AVIF, PDF, plain text, CSV, JSON and generic binary data. Files must be nonempty
and at most 5 MiB. Treat all downloaded data as user content.

In **Connexions → Stockage**, **Créer un espace** prepares private Milk
storage and a draft for one project. The integrated option needs no key.
**Ajouter un bucket → Créer sur AWS** shows a generated bucket name and
region and requires explicit confirmation. AWS charges may apply.
Milk uses the regional AWS endpoint and checks for absence with
[HeadBucket](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadBucket.html)
before [CreateBucket](https://docs.aws.amazon.com/AmazonS3/latest/API/API_CreateBucket.html).
The key needs permission to create the bucket. No ACL or public access
change is requested. If object verification fails, retry the connection
or reconnect by the generated name. Check AWS before retrying an uncertain
creation. Removing a connection never deletes an AWS bucket.

Choose integrated storage (64 MiB in PostgreSQL) or a private S3-compatible
bucket (1 GiB per app). Milk caps the number of files at 5,000 and reserves
20 MiB across an app's previews. Use a public HTTPS endpoint on port 443
that supports path-style addressing, for example
`https://s3.eu-west-3.amazonaws.com`. Enter the bucket name separately,
the provider's signing region, an access key ID and the secret access key.
Grant GetObject, PutObject and DeleteObject for the app's prefix. Milk writes,
reads and deletes a random 32-byte probe when connecting the bucket. Objects
use `milk/<app-id>/<file-id>` and the browser never receives an S3 credential.

Switching to S3 keeps earlier integrated files readable and routes new uploads
to S3. Reconnect the same endpoint and bucket to rotate credentials. Milk
blocks switching away from a bucket while files still reference it.
Disconnecting removes the keys. Removing the app deletes Milk's metadata and
integrated files. S3 objects remain in the customer bucket. Apply the bucket's
own retention and backup policies, including any previous object versions.

S3 uploads reserve quota until the object is ready. If the process stops
between writing the object and confirming it in PostgreSQL, the unfinished
file stays invisible. After an hour, the next upload or bucket switch
releases abandoned reservations. Milk never deletes an unconfirmed object
from your bucket automatically. Include these objects in your retention
policy and reconcile the bucket inventory with `milk.files` before cleanup.

## Scheduled jobs

In **Studio → Tâches**, choose **Nouvelle tâche**, a schedule, the target team
table and values. Publish the draft and activate the schedule. The manual
button writes to production even while a job is paused. It preserves the
next scheduled time. An agent can include the same definition in `milk.yaml`.

```yaml
services:
  database:
    schema: milk/schema.yaml
  jobs:
    daily:
      cron: "0 8 * * *"
      timezone: Europe/Paris
      action:
        type: insert
        table: metrics
        values:
          day: { clock: today }
          total: { aggregate: sum, from: orders, column: amount, where: { paid: true } }
          orders: { aggregate: count, from: orders }
    refresh:
      cron: "0 9 * * 1-5"
      action:
        type: update
        table: orders
        where: { paid: true }
        values:
          checked_at: { clock: now }
```

Here metrics has day (text), total and orders (numbers). Orders has amount
(number), paid (boolean) and checked_at (text). Use declared team
tables for editable data. Use report tables for internal, append-only data. Jobs have a dedicated actor named `job/<name>`. Values may be scalars,
a UTC timestamp (`now`), a local ISO date (`today`) or an aggregate.
Count rows with `count`. Use a numeric column for `sum`, `avg`, `min` or
`max`. Empty sets give zero. Equality filters are combined with AND and are
mandatory on updates. Milk rolls back changes exceeding 1,000 affected rows.

Up to 12 jobs use numeric, five-field [Croner](https://github.com/Hexagon/croner)
expressions with lists, ranges and steps, plus an IANA zone (UTC by default).
The server checks for due jobs every ten seconds. Multiple replicas share
a PostgreSQL queue. A local task claims the run, writes its data, records the
outcome and advances the schedule in one transaction. An interruption leaves the job
eligible for retry. Downtime produces a single catch-up run for the latest
missed occurrence. Failed actions roll back to a savepoint and advance to the
next scheduled time. Studio shows the last 40 runs out of 200 retained per app.
A definition change, removal and later restoration, or ownership transfer
requires a new opt-in. A frontend-only release preserves the existing clock.

## Hourly API snapshots

[Configure a dashboard](dashboard.md) from **Studio → Tâches → Synchroniser
une API** or a draft with an `api_snapshot` job. Choose an HTTP action marked
**Tâches uniquement** or **Application et tâches planifiées**. Scheduled
tasks run on the server while all browser tabs are closed. A new task
requires publication and activation. Use `milk jobs <slug> --json` to see
schedules, recent results and missing access. A POST with an unknown
outcome should be investigated at the provider before another manual run.

## JavaScript and checks before publication

In **Studio → Tâches → Script JavaScript**, choose a standalone calculation,
rows from a team or report table, or one HTTP action authorized for tasks.
Use **Tester le calcul** with synthetic JSON. Return an object matching the
report table. The [dashboard guide](dashboard.md) includes complete examples.

Use **Tester la tâche** on a draft to check the selected input and output
without writing app data. Local inputs come from the preview database.
An authorized shared metric reads the other application's published value.
Requests to providers use real credentials and count against quotas.
Review the destination and inputs. Confirm each POST separately and check
the provider before repeating any uncertain operation. The result appears
in the release dialog. A failure is advisory and does not change the usual
code or authorization requirements. Starting the schedule remains a separate
decision after publication.

## Daily Stripe snapshot

Choose a saved balance read in **Studio → Tâches → Nouvelle tâche**.
Select a report table, **Relever le solde Stripe**, a currency and the two
destination columns. The Studio includes the action in the proposed draft.
Select the verified account deliberately. Everyone with internal access to
the app can read historical rows. Guests cannot access these tables.

Create a new table in `milk/schema.yaml`.

```yaml
tables:
  balances:
    visibility: report
    columns: { minor: number, currency: text }
```

Include the declaration and job in `milk.yaml`. Substitute the approved
action name if the organization chose a different prefix.

```yaml
services:
  database: { schema: milk/schema.yaml }
  api: [stripe_solde]
  jobs:
    morning:
      cron: "0 8 * * *"
      timezone: Europe/Paris
      action:
        type: stripe_balance
        api: stripe_solde
        currency: eur
        table: balances
        amountColumn: minor
        currencyColumn: currency
```

Review and publish. **Exécuter maintenant** performs a real read on the
live installation even while the schedule is paused. Check the currency,
integer amount and creation time, then choose **Activer**. The first
scheduled read uses the next occurrence in the selected time zone.

The task reads the [available Stripe balance](https://docs.stripe.com/api/balance/balance_retrieve).
Store the integer as returned. Display it using the currency's
[minor unit](https://docs.stripe.com/currencies#zero-decimal). Do not combine
currencies. Preserve the latest successful value and timestamp on errors.
Missing and duplicate currency entries are failures. An explicit zero or a
negative available amount is valid.

Milk reserves a slot for 60 seconds and releases the database connection
before the GET. If the worker stops, another worker can retry after expiry.
Only the current worker can append. Revoking the grant during a request
prevents the result from being stored. The job cannot send notifications or
run arbitrary URLs. The local CLI and draft previews never make these reads.
Report seeds apply to preview data only.

## Verification

Run `node --import tsx --test tests/tenant-runtime/{services,jobs,guests}.test.ts`.
After a build, `node --import tsx --test tests/e2e/services.browser.ts` covers
the Studio forms, drafts, DNS, player, live data and simulated delivery.
`node --import tsx --test tests/tenant-runtime/s3.integration.mjs` separately
checks signed requests against disposable MinIO in Docker. Set
`MILK_TEST_MINIO_IMAGE` to a local image ID to avoid a pull.

### Check the exact release

Use the revision selector in Studio to keep source, task definitions and
test data on the same draft. Service credentials and production variables
take effect immediately. In contrast, declaring an action affects production
after publication. The approval screen links to the specific request and
rechecks that the revision is still current. Access is attached to the app
and action, including subsequent releases that declare it. A change to the
destination, method or accepted fields requires a fresh review.

Validate the primary action in an isolated preview. For example, a Slack
message must have a nonempty `text` field. A mock cannot turn invalid input
into a success. Milk displays missing and malformed fixtures separately
from access errors. When `API_OUTCOME_UNKNOWN` or `API_SENT` is returned,
check the destination before attempting another send. The former indicates
uncertain delivery and the latter a confirmed write with an unusable reply.
