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

## Player

1. Fetch detail in trusted control. Choose the live revision or the explicit
   preview ID. POST JSON `{revisionId}` to `/api/apps/:slug/frame`.
   On this and every runtime POST send `X-Milk-Version` (detail.version)
   and `X-Milk-Environment` (production or preview) as preconditions.
   These can only narrow access. They prevent a mounted preview switching
   to production on promotion or a stale player resuming after rollback.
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
on every /_milk/ response and credentialless CORS for opaque module loads.
Exclude /_milk/ paths from request logs and telemetry at every proxy.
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
