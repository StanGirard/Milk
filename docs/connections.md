# Member connections

## Server setup

After migration, mount once on the control Hono server. Use the canonical
origin, CSRF and request limits and preserve auth HTTPException responses.
Keep request bodies, authorization headers and provider URLs out of logs.

```ts
import { registerConnections } from "./connections/index.js"

const connections = registerConnections(app, {
  pool, secret, requireActor: auth.requireActor, requireAdmin: auth.requireAdmin,
})
// Pass connections to registerRuntime and connectionStatus: connections.status to registerPublisher.
```

Use the stable MILK_SECRET as secret. Set MILK_CRISPY_URL to the trusted
public HTTPS MCP endpoint including its path, then restart the server.
An explicit `crispyUrl` option takes precedence. No plugin is required.
The catalog always contains `crispy@1`. With no endpoint the service
reports disabled and cannot save a Crispy token.

Personal bearer tokens use compact JWE with jose (direct A256GCM). HKDF
derives a key per actor, connector version and endpoint from MILK_SECRET.
Changing the secret or moving an endpoint makes the stored binding unusable.
Restoring the original settings reactivates it unless the member replaced
or deleted it. Deleting a binding revokes Milk's access. Revoke the token at its issuer too if exposed.
A request already received by a provider cannot be recalled.

## Studio

Use the [core contract](contract.md) in the signed-in control portal. Use
same-origin browser sessions for mutations. Keep secrets out of URLs,
local storage, app code, source files and frames.

1. GET `/api/connectors` for versions and approved tool names. GET
   `/api/connections` for the caller's usable bindings and timestamps.
   A catalog entry with `available: false` is **Désactivé**. Hide **Connecter**
   and **Remplacer** in this case. The optional `inactive` array on
   `/api/connections` lists only the caller's unusable connector IDs so
   **Révoquer** remains available even when the endpoint is disabled.
2. For another provider, an administrator enters its trusted HTTPS MCP
   endpoint. POST `/api/connectors/discover` with `{url, token?}`. Use an
   optional personal discovery token independently of existing bindings.
   Display returned names, descriptions and input schemas as untrusted data.
3. Require explicit confirmation that **each** selected operation only
   reads data, including those without hints. The server excludes tools
   marked destructive or non-read-only. Annotations alone cannot establish
   safety. Review the actual provider and use least-privilege tokens.
4. POST `/api/connectors` with `{id, name, url, tools, token?}`. Supply the
   selected names and repeat the transient token if necessary. Start at
   `directory@1` and increment versions sequentially. Existing versions and
   the built-in Crispy family are reserved. Registration rediscovers and
   compares the reviewed definitions. Discover again on TOOL_CHANGED.
   The review cache holds up to 64 actor/endpoint pairs for ten minutes
   per process. Route both steps to the same instance.
5. Discovery and registration never bind the administrator's account.
   Each member separately PUTs `{credentials:{token:…}}` to
   `/api/connections/:connector` for one version, replacing any old token.
   DELETE that path to disconnect. Clear token fields after submission.
   A binding indicates a decryptable token. The provider checks validity
   at call time.

## Runtime and types

App detail calls `connections.status(actorId, manifest, client)` after
authorization, using the live revision and the same transaction client.
An unknown version or unapproved tool yields `error`. A missing operator
endpoint yields `disabled`. Otherwise the caller's locally decryptable
binding yields `ready`, and a missing or unusable binding yields
`disconnected`. Status never contacts the provider or verifies the account.

Use `await connections.tools(connector)` server-side for type
generation. It returns approved Tool metadata with an optional outputSchema.
Expose only the aliases and tools the manifest allows. Use unknown for
untyped results. Neither metadata nor a manifest grants access.

Runtime calls `connections.call({appId, environment, revisionId, actorId, call})`
using server-resolved context and a core ConnectionCall. It resolves the
stored manifest, active membership, current revision, viewer identity,
approved recipe and personal binding. It rechecks access before tools/call
and before returning JSON. Handle errors by status and code, including
DISCONNECTED, TOOL_DENIED, TOOL_CHANGED, PREVIEW_DENIED and UNAVAILABLE.
Never display raw upstream errors.

For `crispy@1`, call
`milk.connections.crispy.crispy_find_tenders({deadline_within_days: 7})`.
The accepted numeric range is 1 through 7. The [SDK generator](sdk.md)
currently infers `unknown` from a name-only allow list. For the SDK owner,
`connections.tools("crispy@1")` provides the output schema for this result.
All six tender fields are required, even when their values are null.
Handle an empty array. Extra provider fields are omitted.

```ts
type CrispyResult = {
  count: number
  tenders: Array<{
    opportunityId: string
    externalId: string | null
    title: string | null
    buyer: string | null
    deadline: string | null
    daysLeft: number | null
  }>
}
```

## Preview and local fixtures

Commit optional synthetic `milk/fixtures.json` in the editable source.
Use UTF-8 JSON up to 256 KiB, keyed by alias then tool. For example,

```json
{
  "crispy": {
    "crispy_find_tenders": {
      "count": 1,
      "tenders": [{
        "opportunityId": "demo-01",
        "externalId": null,
        "title": "Exemple fictif · Mobilier",
        "buyer": null,
        "deadline": "2030-04-10T12:00:00Z",
        "daysLeft": 3
      }]
    }
  }
}
```

Keep this file in CLI source uploads and checkouts, outside the frontend
assets. Local development should use the same alias and tool lookup without
loading credentials. Label preview and local results **Données fictives**
in the panel. Keep that label outside the tool result to preserve its shape.

In hosted previews, only an active owner or editor can use the exact immutable, never-activated
revision based on the current version. The server checks the manifest,
approval, arguments and result contract. Missing or invalid fixtures fail
with PREVIEW_DENIED. No binding lookup or MCP session occurs. Production
ignores this file even on failure. Never include real data in fixtures.

## Provider requirements and verification

The registered URL pins an HTTPS origin and path without userinfo, query
or fragment. Socket lookups query the system's DNS servers directly, ignore
the hosts file and reject private, local and special addresses.
Redirects are disabled. Use network egress controls as defense in depth.
Each operation initializes a fresh Streamable HTTP session with a 15 s
deadline, 2 MiB per response, 16 list pages, 256 tools, 256 KiB of read-only
tool metadata and 64 KiB of call arguments. A final DELETE ends the session. JSON and SSE responses must return
the matching JSON-RPC ID. Return structuredContent or one JSON text item.
Credential fields and echoes of the current bearer are rejected.

Imported input and optional output schemas must be object-rooted and
accepted by strict Ajv. Use the common draft 7 / 2020-12 subset with type,
properties, required, additionalProperties, items, enum, const, anyOf,
allOf, oneOf, numeric bounds and multipleOf, minimum and maximum lengths,
item counts and property counts. Title, description, default and examples
are annotations. Limit schema bodies to 16 KiB and nesting to 12 levels.
References, regexes, formats and unknown keywords are unsupported.
Re-register changed definitions as a new version.

From the repository root after `npm ci`, run
`node --import tsx --test tests/connections/connections.test.ts tests/composition/status.test.ts`.
After `npm run build`, run `node --test tests/composition/status.browser.mjs`
with PostgREST and Playwright Chromium installed to check the portal across restarts.
The suite uses real auth, disposable PostgreSQL and a synthetic MCP server
on loopback. Only the test harness substitutes the HTTP client destination.
Use an unprivileged user with initdb and pg_ctl available via PATH or pg_config.
