# Milk HTTP and runtime contract

One account may have several organization memberships. Each browser session
selects one organization. CLI tokens are pinned to their issuing organization.
Use relative ESM imports ending in `.js`. The browser-safe
`packages/core/src/index.ts` exports the named DTOs below and a Zod
`NameSchema` for each. `routes` maps operation to method, path, input
(JSON body, or {}), output. `Input<'deploy'>` and `Output<'deploy'>` infer
the wire types. Failures are ApiError {error:{code,message}}. Return 400
for invalid input, 401 for missing identity, 403 for insufficient permission,
404 for absent or hidden resources, 409 for version conflicts, 503 for
unavailable services. Times are ISO UTC strings, IDs opaque strings,
versions positive integers for live apps (0 for a draft-only app). Path parameters are separate from bodies.

## Integration

- `apps/server/src/base/index.ts` exports migrate(pool: Pool): Promise<void>,
  MetadataStore (new MetadataStore(pool), .pool, .transaction(async client => ...),
  .getRevision(slug, revisionId)), and type ProvisionDatabase.
  getRevision returns Promise<StoredRevision | null>, where StoredRevision
  contains id, appId, authorId, baseVersion, manifest, source, assets,
  changes and createdAt (Date). Authorize source access before lookup.
  Call migrate before serving. Run from repository root with
  `apps/server/migrations/001_metadata.sql` present. The build bundles the
  organization and lifecycle migrations from
  `apps/server/migrations/002_organizations.ts` and `003_lifecycle.ts`.
- Integration entry `apps/server/src/main.ts` composes Hono. The module
  entrypoints under `apps/server/src/` are `auth/index.ts` (registerAuth),
  `publisher/index.ts` (registerPublisher), `data/index.ts` (provisionDatabase),
  `connections/index.ts` (registerConnections), `runtime/index.ts` (registerRuntime).
  The identity and domain modules use the same origin and auth guards.
  Route handlers enforce authentication,
  origin, membership, path safety, quotas and policy on every request.
- Data exports provisionDatabase: ProvisionDatabase with signature
  `(client: PoolClient, request: {appId:string, environment:'production'|'preview', revisionId:string, actorId:string, schema:DatabaseSchema, seed?:Seed}) => Promise<void>`.
  Publisher holds the app lock and owns BEGIN/COMMIT. Data uses that client,
  writes milk.environments, applies compatible changes and initial seed only,
  and throws on unsafe changes. Each preview has a distinct role and schema
  isolated from production and other previews. Match preview revision to
  environments.revision_id before data access.
- Server-only DemoConfig {enabled:boolean, fixturesDir?:string} defaults to
  disabled. Enabling requires fixturesDir. Only an isolated demo can use synthetic
  fixtures. Never select fixtures by request or fall back to them on failure.

## HTTP

All paths below start with /api. Empty bodies use {}. Ok is {ok:true}.
Session cookies for portal, bearer CLI tokens scoped to their issuing user.
Never return stored token hashes or encrypted credentials.

|Operation|Method and path|Input|Success|
|---|---|---|---|
|me|GET /me|{}|Me {user:Actor or null,isAdmin:boolean}|
|context|GET /context|{}|{user:Actor,organization:Organization}|
|options|GET /options|{}|{signup,google,email,domains} booleans|
|register|POST /register|{name,email,password,organization}|Me|
|google|POST /auth/google|{returnTo?,invitation?}|{url}|
|organizations|GET /organizations|{} (optional query `app`)|Memberships|
|createOrganization|POST /organizations|{name}|Memberships|
|renameOrganization|PATCH /organizations/:id|{name}|Memberships|
|switchOrganization|POST /organizations/:id/switch|{}|Memberships|
|login|POST /login|{email,password}|Me|
|join|POST /join|{token,name,email,password}|Me|
|changePassword|POST /password|{currentPassword,newPassword}|Ok|
|requestReset|POST /password/request|{email}|Ok|
|resetPassword|POST /password/reset|{token,newPassword}|Ok|
|logout|POST /logout|{}|Ok|
|invite|POST /invites|{email?}|{token,expiresAt}|
|pendingInvites|GET /invites|{}|{invites:{id,email,createdAt,expiresAt,sent}[]}|
|revokeInvite|DELETE /invites/:id|{}|Ok|
|acceptInvite|POST /invites/accept|{token}|Memberships|
|emailInvite|POST /invites/email|{token,email}|Ok|
|members|GET /members|{}|{members:WorkspaceMember[]}|
|setMember|PATCH /members/:userId|{isAdmin?,disabled?}|Ok|
|tokens|GET /tokens|{}|{tokens:CliToken[]}|
|mintToken|POST /tokens|{name}|{token,id,expiresAt}|
|revokeToken|DELETE /tokens/:tokenId|{}|Ok|
|apps|GET /apps|{}|{apps:AppSummary[]}|
|publicAccess|GET /apps/:slug/public-access|{}|PublicSettings|
|setPublicAccess|PUT /apps/:slug/public-access|{version,revisionId,shareId,fields,password?}|PublicSettings|
|publicCard|GET /public/:slug/card|{}|{slug,version,title,description,file,artwork}|
|publicApp|GET /public/:slug|{}|{slug,name,revisionId,version,shareId,url,passwordProtected?:true}|
|unlockPublic|POST /public/:slug/unlock|{password}|Ok|
|lockPublic|POST /public/:slug/lock|{}|Ok|
|publicRuntime|POST /public/:slug/runtime|{version,revisionId,shareId,request}|PortResponse|
|audience|GET /apps/:slug/audience|{}|{organization:boolean,public?:boolean,passwordProtected?:boolean}|
|setAudience|PUT /apps/:slug/audience|{organization:boolean}|{organization:boolean,public?:boolean,passwordProtected?:boolean}|
|resolveAppLink|POST /links/resolve|{host}|{slug}|
|domains|GET /apps/:slug/domains|{}|{domains:Domain[],managed?:string,allowCustom?:false,inactive?:string[]}|
|zones|GET /domain-zones|{}|{zones:Zone[],admin:boolean}|
|addZone|POST /domain-zones|{host}|Zone {host,verified,target,challenge?,assigned}|
|verifyZone|POST /domain-zones/verify|{host}|{txt,wildcard,verified}|
|removeZone|DELETE /domain-zones|{host}|Ok|
|subdomain|POST /apps/:slug/subdomains|{zone,label}|Domain|
|addDomain|POST /apps/:slug/domains|{host}|Domain|
|verifyDomain|POST /apps/:slug/domains/verify|{host}|Domain|
|removeDomain|DELETE /apps/:slug/domains|{host}|Ok|
|inventory|GET /admin/apps|{}|{apps:InventoryItem[]}|
|detail|GET /apps/:slug|{}|AppDetail|
|cover|GET /apps/:slug/cover/:revisionId|{}|PNG or WebP bytes|
|favorite|PUT /apps/:slug/favorite|{favorite:boolean}|Ok|
|grant|PUT /apps/:slug/members/:userId|{role:'viewer' or 'editor'}|Ok|
|remove|DELETE /apps/:slug/members/:userId|{}|Ok|
|deleteApp|DELETE /apps/:slug|{confirm:slug}|Ok|
|transfer|POST /apps/:slug/transfer|{userId}|Ok|
|deploy|POST /deploy|DeployInput|DeployResult|
|starter|POST /starters|{template,slug,mode?,balanceAction?,slackAction?}|DeployResult|
|schema|GET /apps/:slug/schema|{}|{revisionId,version,schema:DatabaseSchema or null}|
|schemaPlan|POST /apps/:slug/schema/plan|{schema:DatabaseSchema or null}|{version,status,create,add,restore?,conflicts}|
|editor|GET /apps/:slug/editor/:revisionId|{}|Checkout plus {direct,editable}|
|editDraft|POST /apps/:slug/edits|{revisionId,version,files}|DeployResult|
|exchanges|GET /apps/:slug/exchanges|{}|AppExchangeCatalog|
|grantExchange|PUT /apps/:slug/exchanges|{revisionId,version,operation,target,interactive,scheduled,revision?}|Ok|
|exchangeLayout|GET /apps/:slug/exchange-layout/:revisionId|{}|{direct,cards:[{name,label,format?}]}|
|createDraft|POST /apps/:slug/drafts|{revisionId,version,email?,storage?,api?,job?,schemaChange?,exportAction?,importAction?}|DeployResult|
|guests|GET /apps/:slug/guests|{}|{ready,guests:Guest[]}|
|addGuest|POST /apps/:slug/guests|{name,email}|Ok|
|revokeGuest|DELETE /apps/:slug/guests/:guest|{}|Ok|
|guestSession|GET /apps/:slug/guest|{}|{session:GuestSession or null}|
|guestRequest|POST /apps/:slug/guest/request|{email}|Ok|
|guestEnter|POST /apps/:slug/guest/enter|{ticket}|Ok|
|guestLeave|POST /apps/:slug/guest/leave|{}|Ok|
|resources|GET /resources|{}|{admin,projects,owned,secrets,variables,serviceKeys}|
|setTeamVariable|PUT /variables/:name|{value,previewValue?,revision?,allowed}|Ok|
|removeTeamVariable|DELETE /variables/:name|{revision}|Ok|
|integrations|GET /integrations|{}|ApiCatalog|
|connectionTarget|GET /integrations/targets/:slug|{}|{id,ownerId}|
|createSecret|POST /secrets|{app?,name,value,returnRef?}|Ok with optional secret reference|
|rotateSecret|PUT /secrets/:secret|{app?,revision,value,confirmAccountChange?}|Ok|
|removeSecret|DELETE /secrets/:secret|{app?,revision}|Ok|
|newIntegration|POST /integrations|{app?,label,key? or secret?,definition,projects?}|Ok|
|changeIntegration|PUT /integrations/:integration|{app?,revision,key? or secret?,definition?,enabled?,confirmAccountChange?}|Ok|
|removeIntegration|DELETE /integrations/:integration|{app?,revision}|Ok|
|grantApi|PUT /integrations/:integration/apps/:slug|{revision,appId,allow:string[],request?:{revisionId,name}}|Ok|
|appConfig|GET /apps/:slug/config|{}|AppConfig|
|setVariable|PUT /apps/:slug/variables/:name|{value,previewValue?,revision?}|Ok|
|removeVariable|DELETE /apps/:slug/variables/:name|{revision}|Ok|
|buckets|GET /buckets|app? or manage=1 (query)|{buckets:TeamBucket[],projects?:ResourceProject[]}|
|grantBucket|PUT /buckets/:bucket/access|{revision,allowed}|Ok|
|provisionBucket|POST /buckets/aws|{app?,confirm:true,bucket,region,(accessKeyId,secretAccessKey) or secret}|Ok|
|addBucket|POST /buckets|{allowed?,provider:"s3",endpoint,region,bucket,(accessKeyId,secretAccessKey) or secret}|Ok|
|rotateBucket|PUT /buckets/:bucket|{accessKeyId,secretAccessKey} or {secret}|Ok|
|deleteBucket|DELETE /buckets/:bucket|{}|Ok|
|senders|GET /senders|app? or manage=1 (query)|{senders:TeamSender[],projects?:ResourceProject[]}|
|grantSender|PUT /senders/:sender/access|{revision,allowed}|Ok|
|senderDomains|POST /senders/domains|{key} or {secret}|{restricted,domains:{name,verified}[]}|
|addSender|POST /senders|{allowed?,key or secret,from,name?,recipients}|Ok|
|rotateSender|PUT /senders/:sender|{key} or {secret}|Ok|
|deleteSender|DELETE /senders/:sender|{}|Ok|
|services|GET /apps/:slug/services|{}|ServiceOverview|
|toggleService|PATCH /apps/:slug/services|{service,enabled}|Ok|
|mailDomains|POST /apps/:slug/email/domains|{key?} or {secret}|{restricted,domains:{name,verified}[]}|
|configureEmail|PUT /apps/:slug/email|{key? or secret,from,name?,recipients} or {senderId}|Ok|
|testEmail|POST /apps/:slug/email/test|{}|{id,simulated}|
|forgetEmail|DELETE /apps/:slug/email|{}|Ok|
|configureStorage|PUT /apps/:slug/storage|{provider:"milk"} or {provider:"team",bucketId} or {provider:"s3",endpoint,bucket,region,(accessKeyId,secretAccessKey) or secret}|Ok|
|forgetStorage|DELETE /apps/:slug/storage|{}|Ok|
|jobs|GET /apps/:slug/jobs|{}|{jobs:JobStatus[],runs:JobRun[],health?:JobHealth}|
|scriptExample|POST /apps/:slug/script-example|{code,timezone,data? or rows?}|ScriptExampleOutput|
|jobTests|GET /apps/:slug/job-tests/:revisionId|{}|JobTests|
|testJob|POST /apps/:slug/job-tests/:revisionId/:job|{version,stamp,confirm:true,confirmPost?}|TestedJob|
|toggleJob|PATCH /apps/:slug/jobs/:job|{version,enabled}|Ok|
|monitorJob|PUT /apps/:slug/jobs/:job/monitor|{version,expected}|Ok|
|runJob|POST /apps/:slug/jobs/:job/run|{version}|JobRun|
|review|GET /apps/:slug/review/:revisionId|{}|RevisionReview|
|discard|POST /apps/:slug/discard/:revisionId|{version}|Ok|
|observation|POST /apps/:slug/observation/:revisionId|{event:"opened" or "ready" or "used"}|Ok|
|checks|GET /apps/:slug/checks|{}|{checks:{revisionId,diagnostics:Diagnostic[]}[]}|
|checkout|GET /apps/:slug/checkout|{}|Checkout|
|checkoutDraft|GET /apps/:slug/checkout/:revisionId|{}|Checkout plus baseRevisionId|
|promote|POST /revisions/:revisionId/promote|{version:number,expectedShareId?:uuid or null}|DeployResult|
|rollback|POST /revisions/:revisionId/rollback|{version:number,expectedShareId?:uuid or null}|DeployResult|
|catalog|GET /connectors|{}|{connectors:Connector[]}|
|connections|GET /connections|{}|{connections:UserConnection[]}|
|connect|PUT /connections/:connector|{credentials:Record<string,string>}|Ok|
|disconnect|DELETE /connections/:connector|{}|Ok|
|discover|POST /connectors/discover|{url,token?}|{tools:Tool[]}|
|registerConnector|POST /connectors|{id,name,url,tools:string[],token?}|Connector|
|frame|POST /apps/:slug/frame|{revisionId}|{url}|
|audit|GET /apps/:slug/audit|{}|{events:AuditEvent[]}|
|data|GET /apps/:slug/data/:table|{revisionId?,offset?,limit?,sort?,direction?}|{rows:object[],total?}|
|problems|GET /apps/:slug/problems|{}|{problems:Problem[]}, live revision and open previews|
|runtime|POST /apps/:slug/runtime|{revisionId,request:PortRequest}|PortResponse|

Actor {id,name,email}. WorkspaceMember extends Actor with isAdmin,disabled
(booleans). Only admins manage workspace membership, issue single-use invites and see
inventory without implicit app access. Authenticated app owners can list
active workspace members for sharing. Admins can also list disabled members. Never disable the last admin.
Consume bootstrap only once under lock. Reject disabled users even with
existing sessions/tokens. CliToken {id,name,createdAt,expiresAt}, mint
and revoke only one's own tokens via session. Return plaintext only once.

Password changes require an active browser session and matching Origin.
Supply the current password and a different new password (8–128 characters).
An incorrect current password returns 400 with code `invalid_current_password`.
Success rotates the browser cookie and revokes all previous sessions and CLI
tokens belonging to this user. When mail is configured, a password reset
request returns the same result for unknown, disabled, Google-only and
password accounts. The last group can receive a one-use link valid for
15 minutes. A completed reset revokes every session, CLI token and
outstanding reset link for the account. It does not sign the user in.

Only organization administrators can list or revoke pending invitations.
An invitation may have a null email. Sent indicates acceptance by the mail
relay. The list never returns invitation secrets. Revocation invalidates
the link for both password and Google enrollment.

AppSummary {slug,name,description,role,revisionId,version,updatedAt,ownerName,
favorite:boolean,hasCover?:true,draftCount?:number}. With X-Milk-Drafts: 1
the list includes a positive current-base draftCount for owners and editors
when there are drafts. For the library, adding X-Milk-Previews: 1 also
returns ownRelease and the latest accessible latestDraft (revisionId, createdAt
and own). Viewers receive no draft metadata. This response has a private ETag.
If-None-Match is evaluated after access checks. The shelf can render one recent
author-owned release, or an explicitly selected version. Its sandbox only
forwards bounded reads, never writes, telemetry, secrets, or outbound actions.
A local db.watch reply with snapshot:true requests a single refresh. For compatibility, bearer clients without this header
only see published apps in the list. Only app members can fetch cover bytes
for the current live revisionId. Missing covers and other revisions return
404. The server sets hasCover only for an eligible live image and sends
it as private, no-store binary data. InventoryItem omits role, favorite
and hasCover and draftCount. InventoryItem and AppDetail carry ownerDisabled:true, for
administrators only, while the owner has no active membership. AppDetail adds
members:AppMember[] (Actor + role), revisions:RevisionSummary[],
connections:ConnectionStatus[], database:ServiceStatus, tables:string[]. RevisionSummary
{id,createdAt,authorName,baseVersion:number,preview:boolean,changes:string[]}.
ServiceStatus = 'ready' | 'disabled' | 'disconnected' | 'error'.
ConnectionStatus {alias,connector,allow:string[],status:ServiceStatus}.
Connector {id,name,tools:string[]}. UserConnection {connector,updatedAt}.
Connector ids include the version (crispy@1). Tool {name,description?,
inputSchema:object}. Admins discover HTTPS tools and register immutable
recipes with approved schemas after server-side rediscovery and validation.
Discovery tokens are transient, never persisted or included in responses.
Resolve credentials for the current viewer only. Enforce alias, version,
identity and tool allow list from the selected revision.

Frame issues a short-lived sandbox asset URL after verifying production
or preview access. Audit is owner-only. AuditEvent {id,actorId:string or
null,action,details:object,createdAt}. Studio data inspection (owner/editor)
enforces the same personal/team row permissions as runtime for the actor.

Role = owner | editor | viewer. Members can run production, see app summary
and favorite. Only editors and owners see source, change previews and
revision details. Only owner changes access, promotes, rolls back, transfers
or deletes the app. An organization administrator can also transfer or delete
it while its owner has no active membership. This grants no other access.
Transfer requires another active member of the app's organization. See
[publisher](publisher.md). Filter detail for viewers. Stable /apps/:slug and
/apps/:slug/preview/:revisionId require membership and appropriate role.

Shared limits in bytes (1 MiB = 1048576). Reject oversized requests before
parsing JSON (MAX_DEPLOY_BYTES = 44 MiB). Scan each tree up to MAX_FILES
= 1000, MAX_FILE_BYTES = 5 MiB per file, MAX_SOURCE_BYTES = 10 MiB total
source, MAX_ASSET_BYTES = 20 MiB total assets, measured decoded. Reject
unsafe paths, links, credentials and unscannable source before publishing.
Use validateFiles(files, "source" or "assets") for size/count checks.

DeployInput {manifest:Manifest,source:Files,assets:Files,preview?:boolean,
version?:number,expectedRevisionId?:string,mode?:"draft" or "publish"}. Files = record of relative POSIX path to standard base64
bytes, source rooted at project including milk.yaml, assets rooted at
frontend including index.html. Verify manifest against source. Checkout
{manifest,source,revisionId,version} returns exact live editable tree.
DeployResult {slug,revisionId,version,url,preview:boolean,changes:string[]}.
The original first deployment creates a private version 1 (baseVersion 0).
Legacy updates require preview:true and a positive current version.
With explicit mode, omit preview. Omit version to reserve a new address, or
send the current version to update. Current CLI and MCP clients also send
expectedRevisionId for updates. Under the same lock, it must belong to this
app and identify its active version or a current draft. Older clients that
omit it retain version-only checks. Drafts are isolated proposals, including
before first publication (version 0, draft_id pointing to the latest draft,
no revision_id or activation). Only editors may join a project at version 0.
checkoutDraft returns the exact source of an unactivated draft based on
the current version to an editor or owner, plus baseRevisionId for the
app's current pointer. It never substitutes the live source. Stale, foreign
or activated revisions return 404. Viewers cannot read either checkout.
A direct publish or promotion requires the owner, locks the app and advances
its version atomically. Only a draft can contain static errors. Mode responses
include diagnostics, also available through checks for the current version
and up to 49 recent proposals. Diagnostic is {file,line,code,severity,message},
where severity is error or warning. The authoring API returns CHECKS_FAILED
with locations for a blocked publication. Checks parse reachable scripts,
verify static imports and known exports, and warn about unsupported SDK
calls, data types, filters and sandbox features. They do not execute app
code. Preview leaves version unchanged. Promote only current-base
preview. Rollback only to previous live history. Both append activation,
advance version and move pointer atomically, never mutate revision files,
restore stale grants or drop data. Check policy and schema compatibility.

Review accepts an immutable revision id. It reports the active version,
base version, state (draft, live, history or outdated), schema, diagnostics,
codeValid, canApprove (owner), canPublish, otherDrafts, audience, organization
access and changes. Job changes include before, after and status. The
publication policy determines which changed jobs start. Email and storage say off,
disabled or ready. A declared API action has a contract, access status,
fixture status and, where applicable, a link to the organization's approval
screen. The preview section contains optional timestamps openedAt, readyAt
and usedAt (null when unobserved). The Studio records them through
observation for an open draft only. They are browser observations, never
a test assertion. Review does not run code or reserve approvals. Promotion
and rollback repeat the authoritative checks under lock.

Discard requires the owner and the current version. It immediately closes
the specified draft to data access, checkout, review and publication. At
version 0 at least one draft must remain. The next most recent draft becomes
the default if necessary. Published revisions cannot be discarded.

Manifest mirrors milk.yaml with app (lowercase hyphenated slug), frontend,
optional name, description, design, services.database {schema,seed?},
services.email (true), services.storage {visibility}, services.api (distinct action names), services.imports and services.exports,
services.jobs and
connections record of alias to {connector:'name@1',identity:'viewer',allow:string[]}.
DatabaseSchema {tables:{[name]:{visibility:'personal'|'team'|'report',columns:
{[name]:'text'|'number'|'boolean'|'json'}}}}. Generated id, user_id,
created_at are reserved. Seed maps table names to arrays of JSON rows.
A report is internal to the app's organization members. Guests cannot read,
aggregate or watch report rows. Apps can select, aggregate and subscribe.
Only activated or manually run jobs can append production report rows.
PostgreSQL also enforces this policy. No runtime role can update or delete
report rows. Report fixtures are for isolated previews. Visibility is
immutable, including across rollback.

A database schema file may use YAML, JSON or a JS/TS module with exactly
one default export of a literal object. TS accepts a trailing `as const`.
The module must be outside the served tree. The publisher does not import it.
It rejects duplicate properties, computed keys, expressions and calls.
The CLI and MCP recognize `milk/schema.{js,ts,yaml,yml,json}` when creating
a manifest. Multiple candidates require an explicit choice.

`schemaPlan` is read-only and requires editor access. It accepts a proposed
model or null (no service). It checks the current release and the physical
types retained after earlier activations, without returning unrelated
hidden names. `version` is the base version. `status` is `unchanged`,
`additive`, `disable` or `incompatible`. `create` lists new tables, `add` lists
`table.field type`, and optional `restore` lists previously installed names
that would become visible again. `conflicts` lists incompatible changes.
No app, draft, table or data is written. Draft and activation transactions
repeat compatibility checks against the actual installed database.

The schema endpoint returns only the active database definition to editors.
For the data inspector, use limit (1–500) with optional offset, sort and
direction (asc or desc) as query parameters for ordered rows and a visible
row count. An optional revisionId selects the exact current release or
a current-base draft visible to the caller. No parameters retains the
legacy response.
createDraft copies the current release or a current-base preview into an
isolated draft. Optional email (true), storage ({visibility}), api (action name) and job
({name,definition}, null definition removes a task) update milk.yaml in
the copied sources. The same analysis and promotion rules apply.

Setting `storage.provision` to true also creates the first integrated file
space in the draft transaction. This requires an owner in a browser and
fails if storage is already configured. Publishing the draft enables its SDK
declaration. Storage credentials never enter a revision.

## Public access

An installation starts with no rows in milk.public_apps or milk.protected_apps.
The owner's browser reads PublicSettings
{version,revisionId,shareId,fields,available,passwordProtected?} and must
return the same version, live revision and previous share ID to change it.
A null shareId means private. A null fields input revokes the grant. An empty
object allows only the live site and its bundled assets. A nonempty map selects
team tables and exact columns, applying to all present and future rows plus
id and created_at. No personal data, report tables or user_id are eligible.
A selection continues across releases for matching columns. New columns
require a new selection. Transfer or owner deactivation revokes access.

On a shared site a password of 8 to 128 characters protects the link.
Omit it to preserve the current setting. Send an explicit null password
to remove the protection or null fields alone to make the app private.
Only the verifier is stored. The response and audit log never include
the password or its verifier. X-Milk-Visibility: 1 opts into the public
boolean on AppSummary, AppDetail and audience. Both kinds of link are
public in that sense. Version 2 additionally returns passwordProtected
on those responses and on PublicSettings. It also indicates an unlocked
protected link with passwordProtected:true on publicApp.

Without a valid visitor session, protected sites return 401 on publicApp
and publicRuntime. The browser sends the password in a same-origin JSON
POST to unlockPublic. Ten failed attempts per minute per grant exhaust the
shared allowance. Success issues a separate HttpOnly cookie for this app,
valid for 12 hours. The frame grant is bound to the same visitor session.
lockPublic clears this cookie and revokes that session immediately.
Changing sharing settings invalidates all existing visitor sessions and
frames. A new live release retains protection and requires a fresh frame.

The public entry at /apps/:slug uses publicApp and publicRuntime with no
workspace identity. Members can use ?visiteur to check this path. Every
visitor grant change rotates shareId. Assets and database requests check
the current live revision, version and grant. Previews never enter this path.
The visitor sees auth.user {id:"public",name:"Visiteur",email:"",publicFields},
null env values and disabled services. Data operations allow only select,
aggregate, browse, describe, series and watch against the approved fields. Filters, grouping and
ordering use the same permission check. Other calls return FORBIDDEN.
A browser that has already displayed content may retain its local copy.

## Link previews

An authenticated member can resolve a managed or verified custom hostname
with `POST /api/links/resolve`. This read-only operation reuses the live
domain rules, including current DNS proofs, then checks the caller’s
organization, app access and published version. Unknown and inaccessible
apps return 404. The request accepts a bare hostname. Neither the CLI nor
the server sends HTTP requests to that hostname.

GET `/apps/:slug` returns the application shell with Open Graph and Twitter
metadata in the initial head. The homepage retains its own metadata.
The current production release must be readable by a new anonymous visitor.
Private sites, password-protected links and draft URLs use a neutral title
based only on the URL slug and omit the image. No session can override this.
The optional `?v=<version>` on a central app link gives messaging clients
a new URL for a fresh preview. Every such link opens the current live app.

GET `/api/public/:slug/card` returns the public title, description, version,
slug, artwork kind (`custom`, `cover` or `generated`) and image basename. Send
no credentials. Private, protected and unknown apps return 404. Fetch the
image at `/share/:slug/:file` on the same origin. The basename changes on
publication or a new grant. Every request rechecks anonymous live access,
even on cache hits. Old images become unavailable after revocation. External
services can retain previously downloaded previews.

Milk reads the first 48 KiB of the published index. It takes og:title,
twitter:title, title and the published app name in order. It reads descriptions
from og:description, twitter:description or the HTML description. It prefers a
local og:image or twitter:image, then milk-share.png, milk-share.webp and
milk-cover.png or milk-cover.webp at the frontend root. Only static PNG and
WebP files up to 512 KiB and 2048 pixels per side are eligible. Without
artwork Milk renders a 1200 × 630 PNG from public text and a hex theme color.
It never executes an app, follows remote URLs or reads app tables for a card.

For a browser promotion or rollback, refresh the visitor grant when
opening confirmation. Send its UUID as `expectedShareId`, or null for a
private site. The owner transaction checks the grant under the app lock.
A password, column or link change invalidates the approval with HTTP 409.
Older callers can omit this field.

## Manual editing in Studio

The editor, editDraft and exchangeLayout operations require a same-origin
browser session and at least editor access. The revision is the active version
or an open draft based on it. Version zero supports its own draft history.
Editor returns the checkout plus a list of editable paths and a direct flag.
Direct means the editable frontend index and served index are identical.
Only matching text files in this frontend can be changed alongside their
served copies. Configuration files include milk.yaml, the declared schema,
seed, design and milk/fixtures.json. Compiled apps retain their built assets.
The patch is a nonempty source map of base64 replacement files. The archive
bounds and credential checks still apply. The server verifies the immutable
base and the version when committing. The slug and frontend stay fixed.
A save with invalid JS creates a draft with diagnostics. Publishing it fails.

A directly served page can use the SDK's milk-trend element to read a numeric
column (table, column) in descending creation order. It reads a server page
of 2 to 90 rows, respecting the current viewer's scope. Optional attributes
include label, points, tone and format. Both `milk-trend` and `milk-metric`
accept `job` on report tables and `stale-after` in minutes (also spelled
`freshness`). The analyzer checks static declarations and returns
INVALID_TREND or INVALID_METRIC for invalid settings or a missing numeric
column.

In createDraft, schemaChange accepts {type:"createTable",table,visibility,
columns,examples?} or {type:"addColumns",table,columns}. Added columns are
nullable. Examples are synthetic. New draft data comes from the declared
seed. No edits to preview rows are copied into another draft or production.

## Shared operations between applications

See the [Studio and SDK walkthrough](echanges.md). Keys below use local
lowercase identifiers. Each side declares at most 32 operations.

- An export defines a fixed {type:"metric",table,aggregate,column?,where?}
  for a team or report table, or {type:"insert",table,fields} for a team
  table. Count takes no column. Sum, avg, min and max need a numeric column.
  Optional equality filters use at most 16 scalar columns. Inserts require
  1–24 distinct text, number or boolean fields. Personal rows are excluded.
- GET exchanges returns {project,revisionId,version,projects,exports,grants,
  offers,events}. Exports reflect the live revision. Each offer includes a
  project {id,ownerId,slug,name,ownerName} and an import definition. Only an
  owner in the browser sees target choices, grants and recent activity.
  The source owner uses PUT with the published revision and version, operation
  and target {id,ownerId} in the same organization. Each grant returns its own
  revision, required to edit it. Both modes false revokes it. A transfer,
  deletion, changed recipe or full revocation invalidates the old contract.
- In the consuming project, services.imports maps each local alias to
  {source,operation,contract,interactive,scheduled,type,fields?}. Source is
  an immutable project ID. The contract binds one grant. Commands include
  field types and must be interactive only. Imports may request fewer modes.
  Activation, including rollback, revalidates every import. No implicit grant
  follows from publishing either side. Each call checks its own mode again.
- createDraft accepts exportAction or importAction {name,definition}, with
  null for removal. A consumer may supply sample {value:number} or {id:string}
  for its $apps fixtures. For direct HTML with the SDK, a card title adds a
  generated module at the end of main or body. For a metric, optional format
  accepts number, eur, cents or percent. It changes only the display. Set
  card to null to remove the block. exchangeLayout lists cards without returning
  source. Personalized card code is never overwritten automatically.
- RevisionReview includes optional exports and exchanges. Each import has
  name, definition, status (ready, missing, changed or simulated) and fixture
  (ready, missing or invalid). An example alone confers no live access.

## Sharing a sender or a bucket

Only a browser with an active membership can list these resources. With
`?app=slug`, the owner sees resources authorized for that project. Without
parameters, administrators see the whole organization. Other members see
unrestricted resources and those available to a project they own.

Only administrators can use `?manage=1`. Its response also includes projects
with id, slug, name, ownerId and ownerName. Each resource includes access
with a revision, allowed (app IDs or null), and linked (app IDs). A null
allowed value covers current and future projects. An empty list grants none.
Writes take null or a list of distinct {id,ownerId} pairs. Older create
requests with no allowed field retain the previous organization-wide
behavior. The Studio sends an explicit selection. An access update requires
the revision seen by the administrator. Changes to the linked list, owner
of a selected project, or resource configuration invalidate stale decisions.

Authorization permits a fresh link. It never reconnects a previously
disconnected project. Revocation disconnects affected projects immediately.
The email service invalidates guest links and sessions. S3 retains file
metadata and the original bucket destination. Already submitted external
requests cannot be recalled. Transfer clears explicit grants for that app.
Deletion also removes its grants, including when a slug is reused.

## Guest access

A browser session belonging to the owner manages exact email addresses.
Guest contains id, name, email and a nullable lastLogin timestamp. The public
entry point is /acces/:slug. A valid request form returns Ok regardless
of eligibility. The server sends a single-use link through that app's Resend
sender for authorized addresses. The ticket stays in a URL fragment until
the page removes it. Confirmation creates a separate app cookie.
TeamSender contains senderId (UUID), from, optional name, recipients
(members or any) and, for administrators, the number of linked apps (uses)
and attempts in the last 24 hours (attempts).
Only active organization members in a browser see team senders. Only
administrators may add, rotate or delete them. The app owner may select
a sender by ID. The server fixes its identity and recipient policy and
invalidates every linked app on removal. Only team senders configured for
any recipient may deliver guest links. App-specific keys are separate.

GuestSession contains user (Actor), name of the app, version and revisionId.
The frame and runtime endpoints accept X-Milk-Guest: 1 to select this cookie
instead of the portal identity. Guest sessions have viewer access to that
one live app, including its shared data and files. Guest sessions cannot
send mail, use connections, visit previews or call management endpoints.

## Variables and integrations

ApiCatalog returns providers (id, name, service, supported scopes and number
available in this organization) and public action descriptors. Only an active
member can list them. Browsers also receive projects they own. Management
is restricted to administrators in a browser session. Each entry contains
an id, a revision for conditional updates, its label, definition, enabled flag,
update time, grants by app id and 24-hour counts for calls, failures and
uncertain outcomes. Management lists requests grouped by app and source
revision. A grant can include a request reference. It must still be a live
or open revision of that app requesting that action. The resulting access
is granted to the project across publications until revoked or invalidated.

AppConfig returns public variable names, whether an override exists, available
team or private actions, their authorization state and the declared and
requested names. Only the owner's browser receives variable values, editing
revisions and private connection settings. API keys are write-only. A missing
app slug on a connection mutation selects the organization and requires an
administrator. A slug selects one application and requires its owner.
For creation only, a CLI bearer token with the same role may supply a fresh
`key` using `newIntegration`. It must omit Origin, cookies and `secret`.
The token's organization is authoritative. A CLI administrator can resolve
a selected slug to an opaque {id,ownerId} using `connectionTarget`. An
explicit `projects` list grants a new organization connection's actions
only to the listed apps. Creation rechecks every owner and project ID under
lock. Omitting `projects` grants no team access. Existing connections,
their grants, stored secrets and variables require a same-origin browser
session for changes.

The browser-only resources operation lists managed scope metadata. It
includes the administrator's organization resources, the caller's own
project resources and variables that are shared with those projects.
Service keys are labels only. The optional X-Milk-Visibility header opts
the current client into additional visibility and variable metadata.
A team variable requires an administrator. The allowed selection is null
for current and future projects or a list of {id,ownerId} pairs, possibly
empty. Project entries take priority over inherited values. A project
secret suppresses a team variable of the same name. Preview values and
fixtures never fall back to production values. Explicit grants use durable
app IDs and are removed on transfer. Updates require the current revision.

The same scope rules apply to named secrets. With returnRef:true, creation
returns the opaque {id,revision} under secret for subsequent configuration. A value is a nonempty string
of up to 4096 UTF-8 bytes or a pair {accessKeyId,secretAccessKey}. Secret
names are unique within each scope, with the same format as variable names.
Project secrets cannot shadow public variables. The administrator's management
view and the owner's AppConfig include secret metadata with id, name, kind,
destination, revision, updatedAt and uses. Only a browser in that scope can
supply an explicit {id,revision} as secret in place of a literal key or pair.
No lookup by name, inheritance into project keys or value retrieval is allowed.
First verification binds a secret to one destination, even if a provider
rejects the verification. Disconnect all uses before deleting the secret.

Rotation rechecks the affected native services, then commits only if the
revision and users of the secret have not changed. A change of verified
Slack workspace or Stripe key mode requires confirmAccountChange and removes
shared API grants. Stripe mode does not establish a merchant identity.
Transferring ownership removes private secrets with the private connections.

Integration definitions are strict. A fixed HTTPS origin and authentication
strategy allow up to eight named GET or POST routes. A fixed action admits
only declared fields in GET parameters or the POST JSON body. A dynamic
action has dynamic:true, path:"/" and no fixed fields. It accepts a required
relative path, optional scalar query parameters and, for POST only, a JSON
object body. Never supply an origin or credentials in call inputs. Auth
"authorization" places a raw key in Authorization. Other strategies include
"bearer" and "x-api-key". An absent execution field retains interactive
use only. "scheduled" restricts the action to tasks. "both" permits both
modes. An optional projects selection grants newly created team actions to
specific current projects after checking their owner IDs.

The optional HTTP definition field `accept: "json-sse"` sends
`Accept: application/json, text/event-stream`. Existing POST actions sending a JSON-RPC 2.0 tools/call
with a request ID to a path ending in /mcp or /mcp/ also negotiate both
formats automatically on their first request. Other actions default to JSON.
This setting is part of the reviewed action contract and applies to all of
its paths. The transport consumes one JSON response or a complete JSON
event, capped at 1 MiB and nine seconds. For a JSON-RPC 2.0 request with a
string or numeric id the response id must match. Notifications are skipped.
A JSON-RPC error or a tool result with isError=true fails the observation.
Neither JSON nor JSON+SSE initializes a session. No stream reaches a browser.
HTTP 400, 404, 405, 406, 415 and 422 refusals identify the status without
disclosing a response body. An uncertain POST is never retried automatically.

For a provider requiring [MCP Streamable HTTP initialization](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle),
choose `kind: "http"` and `accept: "mcp"` explicitly. Each of the 1–8
actions requires a fixed path, `method: "POST"`, `execution: "scheduled"`,
`mcpTool` (the provider's exact tool name) and the four fields `jsonrpc`,
`id`, `method`, `params`. A job sends a JSON-RPC 2.0 `tools/call` with
a safe integer or string id (up to 256 characters), the approved name
in `params.name` and an optional object in `params.arguments`. Milk checks
this at publication and dispatch. Changing the tool or transport changes
the release fingerprint and invalidates affected shared grants. Device
clients opt into `mcpTool` on action descriptors in `integrations` and
`appConfig` with `X-Milk-Mcp-Tools: 1`.

Milk makes three POSTs to the same approved HTTPS endpoint. It sends
`initialize`, accepts the tools capability and a session-compatible version
(2025-11-25, 2025-06-18 or 2025-03-26), then sends `notifications/initialized`.
It rechecks project access, the credential, release and job lease immediately
before the single `tools/call`. Only Milk supplies the [protocol version and optional session ID](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports).
The requests share one 30-second job deadline. Each JSON or SSE response is
limited to 1 MiB. Only the matching tool response envelope reaches the job.
At completion Milk destroys the HTTP client and discards the session ID.
No DELETE is authorized on a POST-only route. The provider expires its own
session. A session expiry or disconnect ends the run without replay.
The next independent run initializes a fresh session.

A key with no actions is inert. A Slack bot permits plain messages to fixed
channels. An MCP service account uses a registered version and approved tools.
Shared actions require a per-application grant and a declaration on the live
revision. Disabling a service preserves the grants. Changing a destination or
action invalidates the affected grants. Rotation keeps grants when the
definition is unchanged. Ownership transfer disconnects private integrations
and removes API grants. Reusing the same slug never restores an old grant.

## Application services

The owner connects providers with a browser session. A bearer token cannot set
or retrieve provider settings. Email settings are {from,name?,recipients,senderId?}, where
recipients is members (app audience) or any. The optional key replaces the saved
Resend key on an app-specific sender. A linked app stores an encrypted
sender reference and uses the organization key without copying it. Domain discovery can return restricted=true for a send-only key.
The test endpoint only sends to the current owner. Storage settings name the
provider (milk, or s3 with endpoint, region, bucket). S3 setup also takes
accessKeyId and secretAccessKey. An organization can share a bucket.
Owners link by bucketId. The actual object key uses the opaque app id as a
prefix. Removing the shared bucket disconnects its apps and preserves existing
objects and the destination required to reconnect. Secrets are write-only. ServiceOverview carries
activation, declaration and usage, plus public settings for the owner browser.
Preview sends are simulated, and preview files never enter the live bucket.

services.jobs maps up to twelve identifiers to {cron,timezone?,action}.
Use five fields and an IANA zone (UTC by default). Local actions take type
insert or update, a team table, a nonempty values map, and for updates a
mandatory where map of scalar equality filters. Inserts can also target a
report. Only report targets can aggregate another report. Values may also be {clock: today|now} or
{aggregate: count|sum|min|max|avg,from,column?,where?}. Only count omits
column. JobStatus includes name, definition, enabled and nextRun (UTC or null).
JobRun records the version, name, trigger, timestamps, duration, affected row
count and public error code. With job diagnostics enabled a POST has
running:true while the matching worker holds a live claim on its receipt.
After a lost reply only JOB_OUTCOME_UNKNOWN remains.

For deploy, starter and promote, X-Milk-Schedules selects the owner’s policy
for new and modified jobs. The CLI, Studio and MCP use auto by default.
Auto starts append jobs, including authorized GETs and local scripts.
The confirm-post policy additionally approves scheduled provider POSTs
for this release. The paused policy leaves new or changed jobs disabled.
Local updates need explicit activation. An unchanged job keeps its next
slot. Existing pauses are preserved even when the definition changes.
Transfers pause jobs. A rollback defers new or changed jobs. Schedule changes,
version activation and schema provisioning commit as one transaction.
Drafts never dispatch providers or alter schedules. Only a client sending the
header receives schedules in a live release response. Each item reports
name, enabled, nextRun and reason. A repeated promotion returns current
states without changing them. Without a header changed or new jobs stay
paused for compatibility.

A shared metric may be sampled with {type:"app_snapshot",app,table,column}.
Use a services.imports alias with scheduled access. Each success appends one
value in a numeric report column. It never uses the browser or a generic
provider. The schedule is tied to the grant and pauses on loss or replacement
of that grant. A failed call does not insert a value.

An API job uses {type:"api_snapshot",api,method,input?,table,fields}.
The declared HTTP action must authorize scheduled use and the same method.
Each successful read adds a row to a report. Fields map 1–24 column names
to dot-separated paths, including zero-based array indexes, length and
$ for the whole result. An absent, null, oversized or ill-typed field or
GraphQL errors leave the last row intact. The result map is limited to 64 KiB.

In scheduled API input string values, including script sources, `{{now}}`
and `{{hour_ago}}` are UTC instants without modifiers. Calendar variables
use the job timezone (UTC by default). `today` accepts a signed offset of
up to 366 days, `week_start` (Monday) and `week_end` (Sunday) up to 53 weeks,
and `month_start` up to 24 months. Omit a zero offset. `yesterday` and
`week_ago` are fixed aliases for `today-1` and `today-7`.

Calendar variables produce `YYYY-MM-DD` or accept one suffix after the
offset. `|id` produces `YYYY_MM_DD`. `{{today-6|start}}` and `{{week_end-1|end}}`
give the first and last actual seconds of their respective local dates in
UTC (`YYYY-MM-DDTHH:mm:ssZ`). Both bounds are inclusive. This accounts for
short or long days and skipped or repeated midnight. A wholly skipped date
has no valid instant and fails expansion. For an exclusive monthly upper
bound use `{{month_start+1|start}}`. The 32 KiB input limit and the action’s
field, path and query checks apply after substitution.

The CLI exposes schedules and sources through milk jobs and checks connected
contracts through milk check --connected. The owner's scoped CLI token can
change a live schedule with X-Milk-Job-Intent set to enable, enable-post
or disable. An HTTP POST schedule requires enable-post. Browser changes
require same-origin authentication. Manual production runs stay in Studio. A POST advances the slot and creates a JOB_OUTCOME_UNKNOWN receipt
before dispatch. The final transaction updates this receipt. A lost lease
never causes an automatic replay of that POST.

The server allows 30 seconds for an HTTP job call, including an explicit
test or manual run, within its 60-second lease. Interactive calls retain a
nine-second limit, even on an action approved for both contexts. A timeout
after a POST leaves the outcome unknown. Check the provider before retrying.

A script job has `{type:"script", table, code, source?}`. The script is
a strict synchronous JavaScript function body up to 16 KiB, parsed by
Acorn before publication. Milk supplies `now` (ISO UTC), `today` (local
date), `timezone`, `data` (null by default) and `rows` (empty by default).
Choose one input or omit source for a standalone calculation.

- `{type:"api", api, method, input?}` uses the declared, approved HTTP
  action and date expansion of api_snapshot. Milk fetches JSON before
  evaluation. The same POST receipts and credential rechecks apply.
- `{type:"rows", table, columns, limit}` reads 1–24 explicitly selected
  columns of a team or report table in the same revision, optionally
  including created_at. Rows are ordered by created_at and id descending.
  Limit is 1–500. The complete script input must fit in 1 MiB.

A fresh QuickJS WebAssembly instance in a disposable worker runs each
script. It has no host callbacks, module loader, network or credentials.
Interpreter limits are 16 MiB, 256 KiB stack and 300 ms, with a separate
three-second worker deadline and at most four concurrent interpreters per
process. Return a JSON object of 1–24 non-null, typed report columns up to
64 KiB. Only Milk writes the row after rechecking the current job. Script
failures, excess input, invalid outputs and oversize reports never append.

The dedicated Stripe job uses {type:"stripe_balance",api,currency,table,
amountColumn,currencyColumn}. The API must be a declared and approved
Stripe balance GET. The table must be a report. A successful response must
contain exactly one available amount for the requested three-letter lowercase
currency. Store the integer in minor units in a number column and the
currency code in a text column. The generated created_at is the observation
time. Missing or ambiguous amounts produce JOB_CURRENCY. Other failures
include JOB_ACCESS, JOB_PROVIDER and JOB_RATE_LIMIT. No failed read inserts
a row. A concurrent manual request during a reservation returns JOB_BUSY.

The jobs row holds a nullable claim and claim_until. A 60-second lease
reserves each GET occurrence without moving next_run. Network I/O runs outside any
database transaction. The completion transaction checks the lease, owner,
active app revision, schedule, action grant, enabled integration and
credential revision before writing. A pause invalidates in-flight work
even after a rapid resume. Approving a separate project has no effect. Publication, ownership change or a toggle cancels the lease.
An expired worker cannot commit, even if its replacement has already finished.

### Scheduled delivery

On a published app, an editor or owner requesting `X-Milk-Job-Health: 1`
on `jobs` also gets `health`. It contains `version`, `revisionId`,
`checkedAt` and one `sources` entry per live job. The MCP `get_app` tool
exposes these as `jobHealth` when inspecting that live revision. Never infer
draft status from live deliveries. Older clients receive the original shape.

Each source has `name`, `expected`, `status`, nullable `lastSuccessAt`
and nullable `lastScheduled`. A scheduled receipt contains `scheduledAt`,
`startedAt`, `rows`, an optional `running` flag and a nullable error code.
Completed receipts include `durationMs` when available.
It contains no payload. The worker commits the receipt with the data write.
History pruning keeps the latest scheduled receipt and the last successful
delivery of each current job within the 200 retained runs. A burst of manual
runs cannot hide a weekly receipt behind the 40 most recent events.

Only a scheduled occurrence of this version since the most recent activation
can confirm that the schedule works. Check the previous slot in its own
timezone. A live lease or a slot less than one minute overdue is `pending`.
Missing or late deliveries can be `pending`, `stale` or `unknown`. Other
states are `paused`, `unscheduled`, `denied`, `failed`, `empty` and
`passed`. A scheduled append has to write a row to pass. `lastSuccessAt`
can still show a delivery from before a pause in the same version. Neither
tests nor manual runs satisfy a schedule.

Append jobs start as expected sources, including when paused. `monitorJob`
changes this preference independently of enablement and the next run. Local
updates cannot be tracked as report sources. An unchanged definition keeps
the preference on publication. A changed definition resets it. Only an
owner may change it, using a trusted browser origin or a bearer token with
`X-Milk-Job-Intent: track` or `untrack` matching `expected` and no cookies
or browser origin. Stale versions are refused. Audit action `job.monitor`.

### Advisory job checks

GET jobTests reads the latest result per job for an exact live or current
draft revision. It never schedules a run. JobTests contains version, revisionId
and tests with name, status (untested, running, passed, failed, unknown or
stale), optional unavailable (access, busy or local), at, durationMs and
result. A success has {ok:true, rows, columns}. Failures have {ok:false,
error, detail?, fault?}. Detail names the declared column, optional input path,
expected type and actual type or missing/null. A script fault can report a
line number and a fixed error category. The message and stack stay in the
worker. A change of owner, version,
grant, credential or selected integration invalidates old results.

Clients can opt into `X-Milk-Job-Diagnostics: 1` on jobs, runJob, jobTests,
testJob and scriptExample. Failed runs then include the same optional
`detail` and `fault` as checks. For `JOB_SIZE`, `size` gives the projected
row's compact UTF-8 JSON byte count (`bytes`) and `limit` (65,536). This
limit is separate from the provider response and script input limits.
On a snapshot projection failure, `excerpt` contains up to six entries
with a declared path or prefix, kind, and optional array length or object
field count. It contains no response values or unselected field names.
Checks only expose the extra metadata for the matching test attempt.
Clients without the header keep the original response shape. A missing
field in the diagnostics of an older run means the detail was not recorded.

Editors and ordinary CLI reads get metadata only. An owner browser or an
owner token with X-Milk-Job-Intent set to test can obtain a destination
and one-use stamp for a real test. CLI writes require a bearer token without
a browser origin or cookies. POST testJob requires this stamp and
current version. Each POST to a provider requires confirmPost:true. The
request only selects a saved job. The server verifies the owner, active
revision and grant before dispatch and again before committing the check.
Only the owner browser that requested it gets a transient sample of numeric/boolean
fields. A test uses SELECT for the report or update and the exact preview
or production environment for local data. A shared metric reads the approved
producer's published data and counts against its scheduled quota, including
when the consumer is a draft. External calls consume real quota
and may have effects at the provider. The test stores its own lease, audit
event and safe result metadata. No test appends an observation, changes
the calendar or adds a job_run. Tests never change canPublish.

POST scriptExample accepts editor browser sessions and caller-supplied
synthetic JSON up to 32 KiB. It runs the same interpreter with no provider or
table access. Its sample values are returned to that editor. It does not
create a check for any revision.

## MCP

`POST /mcp` sits outside /api. It is stateless and accepts only a bearer CLI
token, never a cookie. It supports protocol revisions 2026-07-28, 2025-11-25
and 2025-06-18. Tools call the routes above with the caller's token, so roles,
organization scope, limits and errors stay the same. MCP requests are limited
to 12 MiB. Editors can also read the source of previews based on the live
version, and the owner that of any revision. A failed operation returns a tool result with `isError` and text
starting with the ApiError code. See [MCP](mcp.md) for the tools.

The server advertises `io.modelcontextprotocol/skills` and resources.
`skills/list` and `skills/get` return metadata for five fixed Markdown
resources with byte sizes and SHA-256 digests. `resources/read` accepts only
those exact URIs. The same content is available through `read_guide({skill})`.
`list_blocks` supplies the registry revision, dependency graph, examples
and imports. `check_app`, `create_app` and `update_app` accept `blocks` and
`registryRevision` for direct source projects. A stale registry pin fails.
`check_app` supports a complete project or the exact `basedOn` revision
with partial edits. Its migration result uses `schemaPlan` for existing apps.

The public downloads `/downloads/milk-cli.tgz` and `/downloads/milk-vite.tgz`
are self-contained Milk distributions with package metadata and notices.
The Vite plugin uses the host project's installed Vite and TypeScript.
`@milk/vite/react` is a separate entry that uses the project's React 19.

## Organizations and portal services

Organization is `{id,name,isAdmin}`. Memberships is
`{current,organizations:Organization[],destination?,loginProvider?}`.
A Google identity has `loginProvider` set to `google`. A direct app link
can ask for an authorized destination by slug. Only a POST switches the
session. An optional `X-Milk-Organization` header asserts the expected
organization for stale-tab protection. It cannot grant access. The Google
callback is a top-level GET navigation to `/api/auth/callback/google`.
Domain is `{host,challenge,target,verified,zone?}`. A zone admin proves
control of a suffix once. App owners assign individual labels within that organization. A verified hostname redirects
to the canonical player, which checks access. Owner-managed organization
access grants the viewer role. A viewer can use in-app actions, including
authorized writes. An app starts private, including when created from a
bundled starter (`dossiers`, `comptoir`, `conges`, `dejeuner`, `stock`, `pistes`, `signal` or
`point-du-matin`, plus `tresorerie` for a draft). The treasury starter only
accepts draft mode and defaults to it. Its optional balanceAction replaces
`stripe_solde`. An explicit slackAction adds a reviewed manual send to that
action. Both parameters are public API names, never URLs or keys. Other
templates reject these parameters. An unavailable address returns HTTP 409 with `SLUG_TAKEN`.

## Storage

Private schema milk. IDs text, timestamps timestamptz, JSON fields jsonb.
PK first field unless noted. IDs on invites, cli_tokens, apps, revisions and
audit default to UUID strings. Supply the first revision ID when creating an
app. SQL timestamps created_at and updated_at default to now(). Set updated_at
explicitly on changes. User IDs reference public."user". Better Auth
uses public."user", "session", "account", "verification" tables. A browser
session may have a selected organization_id. A null value resolves to the
oldest active membership. IDs from legacy installations belong to the
organization named `default` in the database.
Expose only explicitly provisioned app schemas to PostgREST, never public
or milk. Use separate unprivileged data roles, never the metadata owner.

- organizations(id,name,created_at)
- workspace_members(user_id,is_admin,disabled,created_at,organization_id)
  PK (organization_id,user_id).
- invites(id,token_hash unique,email,created_by,expires_at,used_at,created_at,organization_id)
- cli_tokens(id,user_id,name,token_hash unique,expires_at,revoked_at,created_at,organization_id)
- apps(id,slug unique,name,description,owner_id,revision_id,version,updated_at,organization_id,organization_access,draft_id)
- app_domains(host,app_id,challenge,verified_at,created_at)
- app_members(app_id,user_id,role) and favorites(app_id,user_id) composite PK.
  Owner lives only in apps.owner_id. Other roles editor or viewer.
- revisions(id,app_id,author_id,base_version,manifest,source,assets,changes,created_at,diagnostics,has_cover,db_schema)
  unique (app_id,id). JSON manifest, source, assets, changes.
- activations(app_id,version,revision_id,actor_id,created_at) PK (app_id,version).
  Unique (app_id,version,revision_id). Insert app, revision and activation
  together with deferred live FK from apps(id,version,revision_id).
- environments(app_id,environment,revision_id,schema_name unique,role_name unique,
  definition,retired_at) PK (app_id,environment,revision_id), unique app_id where
  environment = 'production'. JSON definition. Discard and activation
  mark superseded preview schemas for collection. The server verifies each
  is still stale, then drops up to ten per app per pass under the app lock.
- connectors(id,name,url,tools,created_by,created_at,organization_id)
  PK (organization_id,id). JSON array of Tool.
  Revisions, activations, connectors and audit are append-only. Deleting an
  app removes its own revisions and activations.
- variables(app_id,name,value,preview_value,revision) PK (app_id,name).
- public_apps(app_id,share_id,fields,updated_at) stores open links.
- protected_apps(app_id,share_id,fields,password_hash,attempts,reset_at,updated_at)
  stores password-protected links separately so earlier releases fail closed.
  The visitor_grants view exposes a single live grant per app without credentials.
- visitor_sessions(id,share_id,token_hash,expires_at) references protected_apps
  with cascading deletion when sharing or the password changes.
- team_variables(organization_id,name,value,preview_value,revision,all_apps).
- variable_grants(organization_id,name,app_id) binds a variable to a project.
- integrations(id,organization_id,app_id,label,definition,ciphertext,enabled,revision,updated_at).
  A null app_id denotes organization scope.
- api_grants(organization_id,app_id,integration_id,name,revision) PK (app_id,name).
- api_events(id,integration_id,app_id,actor_id,created_at,success,outcome).
- action_contracts(app_id,revision_id,name,fingerprint) PK (revision_id,name).
- preview_activity(app_id,revision_id,opened_at,ready_at,used_at).
- dismissals(app_id,revision_id,discarded_at). The open_previews view
  excludes activated, stale and discarded drafts.
- team_senders and team_buckets each store id, organization_id, settings,
  ciphertext, all_apps, created_at and updated_at.
- service_grants(organization_id,app_id,sender_id?,bucket_id?) references
  one resource and one app in the same organization.
- user_connections(user_id,connector,ciphertext,updated_at,organization_id)
  PK (organization_id,user_id,connector).
  Ciphertext is a text envelope including encryption parameters.
- audit(id,actor_id,app_id,action,details,created_at) JSON details, no secrets.
  Events outlive their app. app_id has no foreign key and is never reused.
- app_problems(app_id,revision_id,message,file,line,count,last_seen_at,activation_version)
  PK (revision_id,message,file,line). Zero identifies preview reports.
  A new activation resets the visible counters, including on rollback.

## Runtime port

The SDK may send {type:"milk:unwatch",v:1,id} through the bound port to
cancel an outstanding db.watch on that port. The Player aborts that read
only. Cancellation is local to the transport and is never a runtime write.

SDK calls `window.parent.postMessage({type:'milk:ready',v:1},'*')`.
Parent checks source against its iframe and sends {type:'milk:connect',v:1}
with exactly one MessagePort. SDK checks parent and accepts once.
PortRequest {id:string,op,args} is discriminated by op.

- auth.user takes {} and returns Actor.
- db.query accepts a table and action. Select, insert, update and delete
  keep columns?, values? and filters? (array of {column,value} equalities).
  Select also accepts page {offset,limit,order?:{column,ascending}[]}, with
  deterministic ordering before paging. Aggregate takes metrics (aliases
  for count or {op:sum|avg|min|max,column}), an optional groupBy, optional
  equality filters and an optional window {column,from,to} with an inclusive
  lower and exclusive upper bound. Increment takes increment {id,column,by,
  min?,max?,append?} and optionally columns. A bound that would be crossed
  leaves the row unchanged. With append {table,values}, a counter change
  also inserts one row in the same transaction, under the same actor,
  revision and database role. The row follows normal insert rules, including
  generated fields and visibility. Missing or invisible counters, unchanged
  values and rejected bounds return no rows and insert nothing. An insert
  failure rolls back the adjustment. On success both tables signal changes
  and only the counter row is returned. All actions return arrays of rows.
- `db.query` with `action:"describe"` takes only the table and returns one
  row with the current visibility and allowed model columns, without
  generated fields or row values. The SDK unwraps this with `describe()`.
- `action:"browse"` takes `browse:{columns,offset,limit,sort?,descending?,search?,filter?,includeId?}`.
  It reads 1–12 distinct non-JSON columns other than `user_id`, applies
  a literal case-insensitive substring search (up to 128 characters),
  and returns at most limit + 1 rows. Sort and filter must be projected
  columns. Limit is 1–50, offset 0–10,000,000. The extra row indicates
  another page. Sorting uses an ID tie-breaker.
- `action:"series"` takes `series:{mode,operation,column?,days?,compare?,points?,job?}`.
  Metric mode can count rows or take the latest, sum, avg, min or max of
  a numeric column. A comparison uses the preceding 7, 30 or 90 UTC days
  or the preceding observation for unbounded latest. Daily mode requires
  a period and omits comparison. Points mode takes `operation:"latest"`,
  a numeric column and `points` (2–90), without days or comparison. It
  returns the newest non-null observations in descending created_at and
  id order. Results carry bucket, created_at and value. Bucket 0 is the
  current period, today or the newest observation. Empty buckets have no row.
  A bare job identifier is valid only on a readable report table. It
  restricts all modes to `user_id = 'job/<name>'` before grouping, comparing
  or limiting. It grants no access and never changes the viewer's identity.
  A source with no matching observations returns an empty array.
  Both reads run under the same tenant role and row policies as selects.
  Public requests are restricted to the shared projection.

- db.watch takes {table,cursor?} and returns {cursor}. The first request
  establishes a baseline. Each later request waits at most 18 seconds
  for a different cursor. Only invalidation signals cross this port. The
  caller reads through the normal scoped SDK. Personal cursors are per actor.
  Active waits are limited to 32 per authenticated actor or per public app
  on each server, with 4,000 total. A full public queue returns
  PUBLIC_WATCH_LIMIT. The SDK still reads the visible data and retries the
  watch every 15 seconds. Other errors follow the usual subscription path.
- env.get takes {name} and returns a public string or null. Development and
  previews use the separate preview value or the $env fixture.
- apps.call takes {name,input,idempotencyKey?}. A metric takes {} and returns
  {value,simulated}. An insert takes the exact declared fields and a stable
  idempotency key (1–128 ASCII letters, digits or underscore, dot, slash,
  colon or hyphen) and returns {id,simulated}. Repeating the same command and
  key on the same contract returns the prior receipt. Changed input conflicts.
  Only internal app members can call it in production. Preview and development
  consult $apps in milk/fixtures.json. No outgoing request is made there.
- api.call takes {name,input,method?} and returns JSON. With an optional
  third argument to the SDK such as `{ method: "SLACK" }`, Milk requires that
  method on the configured action (GET, POST, MCP or SLACK) before dispatch.
  It cannot change the approved method. Inputs are limited to 32 KiB.
  Live calls require active, authenticated app members. Guest sessions and
  bearer tokens cannot invoke them. Preview and development use $api in
  milk/fixtures.json. No provider request, secret or live fallback is allowed.
- services.status takes {} and returns {environment, email, storage}.
  environment is preview, development (the local CLI only) or production.
  Email is off, simulated, members
  or any. Guests always see off. Storage is off, personal or team. The
  response includes neither provider identity nor secrets. This is a UI
  hint only. The server checks every operation on its own.
- email.send takes {to,subject,text,idempotencyKey?} and returns {id,simulated}.
- storage.upload takes {name,type,base64} and returns StoredFile
  {id,name,type,size,createdAt}. storage.list takes {before?,limit?,imagesOnly?} and
  returns StoredFile[]. The optional boolean imagesOnly restricts the result
  to image types before applying the page limit. storage.get and storage.remove take {id} and return
  StoredFile with base64 and {ok:true} respectively.
- connections.call takes ConnectionCall {alias,tool,input:object} and returns JSON.
- app.report takes ProblemReport {message,file?,line?} and returns null. The
  SDK sends it for uncaught errors, unhandled rejections, missing files and
  sandbox violations, at most 10 distinct problems per page load. It sees
  only what happens after it loads, so load it first.

The server also records database and connector calls it rejects as invalid.
Problems are grouped by revision, with 20 distinct entries at most, and
carry no user identity. Text can quote app data, so only editors read it.

Each port field `input`, `values`, `filters` and response `data` is limited to
10 MiB of compact UTF-8 JSON. Shared objects are allowed and count once per
occurrence toward the serialized size. Cycles are invalid.

PortResponse is {id,ok:true,data} or {id,ok:false,error:{code,message}}.
Parent supplies app and revision from its own context. No secrets on port.
