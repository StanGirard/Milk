# Member connections

After migration, mount once in the control server with canonical origin,
CSRF checks, request limits and the auth exception boundary.

```ts
import { registerConnections } from "./connections/index.js"

const connections = registerConnections(app, {
  pool, secret, requireActor: auth.requireActor, requireAdmin: auth.requireAdmin,
})
// Pass connections to registerRuntime.
```

- Use the stable MILK_SECRET as secret. The operator sets MILK_CRISPY_URL
  to a trusted public HTTPS MCP endpoint, or supplies crispyUrl directly.
  crispy@1 is visible even without configuration. No plugin is required.
- Runtime calls `connections.call({appId, environment, revisionId, actorId, call})`
  with server-resolved context and a core ConnectionCall. Handle errors by
  status and code. Previews return PREVIEW_DENIED before credential lookup.
  Local development can use isolated synthetic fixtures only. Never retry
  against production or pass credentials to a frame.
- For authenticated app detail use `await connections.status(actorId, manifest)`
  after authorizing access. For type generation `await connections.tools(connector)`
  returns approved Tool metadata including optional outputSchema.
- In Studio use the [contract](contract.md) catalog and connections routes.
  To add a provider, an administrator enters the HTTPS endpoint and optional
  transient bearer token, discovers tools, reviews each read-only operation
  (including tools without annotations), then registers its selected names
  with a versioned ID such as search@1. Registration repeats discovery.
  Each signed-in member separately PUTs `{credentials:{token:…}}` for that
  version and can DELETE it to revoke. Clear token fields after submission.
