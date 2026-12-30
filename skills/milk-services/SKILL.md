---
name: milk-services
description: Connect Milk apps to personal files, managed storage, S3, Resend, APIs, public variables, scheduled jobs and other apps. Use for service activation, permissions and missing access.
---

# Connect services with the right scope

Inspect `get_app` with the requested revision. Compare `review` with live `services`. Use `list_integrations` for configured actions and `list_exchanges` for allowed app operations. Use the existing names and contracts. Check the caller’s role before creating connections. Manage existing secrets and grants in the authenticated Milk settings. Never put tokens, provider keys, signed URLs or private data in sources, instructions, commits or logs.

## Personal documents and S3

Declare the storage visibility under `services` in `milk.yaml`. Match that choice in the component. Each app has one storage scope.

```yaml
services:
  storage:
    visibility: personal
  database:
    schema: milk/schema.js
```

```html
<milk-documents label="Pièces jointes" visibility="personal" upload selectable></milk-documents>
```

1. Check `await milk.services.status()`. Personal files follow the signed-in user. Team files are shared. If storage is off or the scope differs, explain the required setup before uploading. A successful preview can still have disabled production storage.
2. When `get_app.storageSetup` is present, give its `url` to the owner. In the app’s Services settings choose managed Milk storage, a private S3 connection or an organization bucket. Organization storage settings are at `/connections#s3`. Keep keys on the server. Use the same SDK for both providers.
3. Listen for `milk-upload` after a successful import and `milk-file` for an explicit selection. Both events carry metadata including `detail.id`. To attach a selected file, write only its ID into an authorized record. For example `await milk.from("dossiers").update({fichier: event.detail.id}).eq("id", selectedId).select("id").single()`. Check the returned error and retain the selection for retry. Never upload twice because linking failed.
4. Custom UI can call `milk.storage.list({limit:20})` and page with `before` set to the last file ID. Use `upload(file)`, `image(id)` or `download(id)`. The maximum is 5 MiB. Display text with `textContent`. Download returns a Blob inside the player. Browser file downloads, external viewers and embedded PDF frames are blocked. Only offer supported previews.

## Read a scheduled report

Use the job name from `services.jobs` and its table. For `sync_stats` writing to `traffic`:

```js
const { data, error } = await milk.from("traffic").select()
  .eq("user_id", "job/sync_stats").order("created_at", { ascending: false }).range(0, 0)
```

Handle the error, an empty result and a stale timestamp separately. Keep the last known reading dated.
Server pagination keeps this working past 1,000 matching rows. A different job may write to the same table.

For a dashboard, bind `<milk-metric table="traffic" column="visitors" operation="latest" job="sync_stats" stale-after="90"></milk-metric>` and `milk-trend` to the same job. Adapt the column and the delay in minutes to the real schema and cadence. These elements subscribe automatically. Keep zero, missing, delayed and failed states distinct. Confirm the schedule separately through `get_app.jobHealth` or `milk jobs <slug> --verify --expect sync_stats --json`.

## Team actions

Look up existing organization actions before creating credentials. Ask for the specific app grant when the connection exists. Keep a project override for a distinct account or policy.

Declare action names under `services.api`. Call `milk.api.call(name, input, {method:"GET"})` with the documented method. Use provider-approved inputs and response shapes. An action marked for scheduled use belongs in a job. Record test output separately from live results. Direct provider requests from the page are blocked. For a missing grant, provide the returned approval URL and expected scope. For a missing credential use Variables or Connexions at organization or project scope. Read only public variables with `milk.env.get`.

With explicit authorization, an owner can run `milk connections create invoices --app dashboard --url https://billing.example.org/v2/invoices --fields page,limit --execution scheduled`. For a new team connection, an admin replaces `--app dashboard` with `--org --grant dashboard`. Use `--method POST --accept json-sse` for a JSON or event stream endpoint. Prefer a fixed path and an explicit field list. Check the device's active Milk server outside the checkout. The command uses the device login or explicit `MILK_ORIGIN`. A person supplies a fresh provider key at the hidden prompt, or an approved secret manager pipes it to `--key-stdin`. Never ask for a key in chat. Existing secrets and connection changes require the portal.

If an HTTP tool needs MCP initialization use `--accept mcp --tool read_metrics` with its exact tool name and a fixed URL. The connection allows scheduled POST only. Keep the four input fields, for example `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_metrics","arguments":{}}}`. Use `result.structuredContent` or `result.content` in the projection. Milk handles the per-run session. Avoid retrying uncertain calls. Existing JSON and JSON+SSE actions need no changes for stateless tools.

For mail declare `services.email: true` and check the email mode before sending. Owners configure Resend and the sender in Services. Show simulated sends as simulations, require a deliberate user action and reuse the same idempotency key for retries of one intent. Never send real test mail without authorization.

For app-to-app actions copy the offered contract into `services.imports`. Verify source owner approval. Use `milk.apps.call` with a stable idempotency key for commands. Keep fixtures synthetic and separate. Test missing rights, revocation and failures before release.
