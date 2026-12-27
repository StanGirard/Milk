# Serving published apps

After metadata migration and data startup, import from
`apps/server/src/runtime/index.js` and mount once on the control Hono app.

```ts
registerRuntime(app, {
  pool, publicOrigin, secret, requireActor: auth.requireActor,
  query: data.query, connections,
})
```

Use a pg Pool, the canonical PUBLIC_ORIGIN, the server's MILK_SECRET
(32+ characters), and `requireActor(c: Context): Promise<Actor>`.
The gateway checks workspace status, ownership or app membership, live
pointer and preview eligibility together in PostgreSQL. It supplies
`{appId: string, environment: "production" | "preview", revisionId: string, actorId: string}`
plus `query: DbQuery` to query (Promise of record array), or
`call: ConnectionCall` to connections.call (Promise of JSON). Services
must check current access again at execution, resolve physical schemas,
row permissions and viewer credentials internally, and throw Errors with
safe status and code. Studio GET `/api/apps/:slug/data/:table` uses the
same production select as the editor or owner. No elevated read role.

Production always follows the live pointer. Only owners and editors can
use never-activated previews based on the current version. A stale revision
or failed player precondition gives HTTP 409. Access, session and malformed
input failures use the HTTP ApiError envelope. Once authorized, operation
failures return HTTP 200 with a failed PortResponse and the original id.
Service diagnostics stay private. Studio returns `{rows}` or HTTP ApiError.

## Player

1. Fetch detail in trusted control. Choose the live revision or the explicit
   preview ID. POST JSON `{revisionId}` to `/api/apps/:slug/frame`.
   On this and every runtime POST send `X-Milk-Actor` (the signed-in user ID
   captured at mount), `X-Milk-Version` (detail.version) and
   `X-Milk-Environment` (production or preview) as preconditions.
   The gateway authenticates each request and checks membership independently.
   It compares the actor header with that authorized identity before issuing
   a frame or dispatching an operation. A session switch between the parent’s
   session check and POST therefore fails with HTTP 409 if the new member
   otherwise has access. Other v1 consumers may omit these headers.
   They can only narrow access and also prevent a preview switching to
   production on promotion or a stale player resuming after rollback.
2. Create a fresh iframe with sandbox **allow-scripts only**, no referrer,
   and the returned same-origin `url`. Install the listener before setting
   src. Accept one ReadySchema message from exactly iframe.contentWindow
   with origin "null". Transfer one MessageChannel port to that window with
   `{type:"milk:connect",v:1}` and target "*" (opaque origin).
3. Validate PortRequestSchema and POST `{revisionId, request}` to
   `/api/apps/:slug/runtime` using the parent's fixed slug, revision and
   preconditions. Forward a validated PortResponse with matching id.
   Map HTTP ApiError to `{id,ok:false,error}`. Disconnect and close on
   navigation, session change or unmount. Never reconnect a navigated frame.
   See [SDK](sdk.md) for shutdown. Never forward cookies or tokens.

## Hosting

Run from repository root after `npm run build`. Keep canonical host, CSRF,
body limits and safe exception handling in main. Preserve the sandbox CSP
on asset responses under `/_milk/` and credentialless CORS for opaque module loads.
Exclude `/_milk/` paths from request logs and telemetry at every proxy.
`/demo/:slug/:file` serves the three starters used by the front page under the
same sandbox CSP, without a session.
Never enable CORS on the API. The public control shell supports sign-in
at deep links. Private metadata, frames and operations require membership.

Use Vite `base: "./"`, relative assets and `<script src="/sdk.js"></script>`.
Nested documents resolve paths from their own directory. A frame URL is
an authenticated, encrypted asset capability valid for five minutes.
It is independent of browser cookies, rechecked on each asset load and
never accepted by the API. Request a fresh frame to load late chunks after
expiry. The sandbox blocks forms, workers, top navigation and parent DOM
access. Only publish reviewed code. A sandbox cannot prevent an app from
disclosing data it receives, for example through its own navigation.

The shell and its assets come from `dist/web`, the SDK from `dist/sdk.js`
and the CLI download from `dist/milk-cli.tgz`. Serve the gallery at
`/registry/` from the allowlisted files in `examples/registry`. The shadcn
index and items at `/r/*.json` come from `dist/registry`. Query parameters
do not change file selection. Hashed files under `/assets/` stay cached for
a year and go out Brotli-compressed to browsers that accept it. Other public
files revalidate on use. Private responses use no-store.

## Verification

Use Node 22.22+ or 24 with root dependencies, native PostgreSQL tools and
Playwright Chromium. Run as an unprivileged user. The gateway tests use
Better Auth sessions and an isolated socket-only database. The browser
test serves a Vite build and the bundled SDK over a real loopback listener.

```sh
node --import tsx --test tests/runtime/*.test.ts
npm run build
node --import tsx --test tests/runtime/browser.ts
```

In a tree with the identity and data modules and their test harness,
run `node --import tsx --test tests/runtime/services.mjs` with PostgREST
18 on PATH. This exercises invitations, app grants, personal row isolation,
preview seeding, empty production and revocation using disposable local
services. No deployment database or connector credentials are needed.
