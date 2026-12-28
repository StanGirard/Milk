// Shared by the agent-facing CLI and MCP guides.
export const serviceGuide = `## Large tables and live dashboards

- Page on the server with \`await milk.from("orders").select().order("day").range(0, 49)\` (inclusive).
- Ask the database for totals and grouped trends, without loading every row. For example
  \`await milk.from("orders").aggregate({ n: "count", total: { op: "sum", column: "amount" } }, { groupBy: "day" })\`
  returns rows with group, n and total. Optional window is {column, from, to} with an exclusive upper bound.
- \`await milk.from("stock").increment("quantity", -1, { id, min: 0 }).maybeSingle()\` changes the
  row atomically. No match or a bound violation leaves the value untouched and returns null.
- \`const stop = milk.from("orders").subscribe(refresh, onError)\` calls refresh once and after
  visible changes. Query inside refresh to get current rows. Call stop() on teardown.

## Resend, files and scheduled jobs

Request services in milk.yaml. The owner connects Resend and S3 in Studio → Services.
They can select an organization sender or add an app-specific key. An admin can set
up team senders in Connexions. Only team senders allowing external mail can send guest links.
Never request keys from people in chat, add them to files or use fetch for these services.
The declaration alone grants no live provider access. In previews, mail is simulated and
files live in separate temporary storage. Jobs only run on a live release after activation.

\`\`\`yaml
services:
  email: true
  storage: { visibility: personal }
  database: { schema: milk/schema.yaml }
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
\`\`\`

Use up to twelve named jobs with five numeric cron fields, an IANA zone (default UTC)
and team tables. Declare metrics.day as text and total and orders as number in the example.
Use insert, or update with a required where map of equality filters. Values support scalars,
a clock (now for ISO UTC, today for the local day), count, sum, min, max or avg. The owner
activates new or changed jobs in Studio → Tâches. Avoid personal rows and secrets in jobs.

\`\`\`js
const { environment, email, storage } = await milk.services.status();
// Hide sending if email === "off". Label "simulated" explicitly in previews.
// On an explicit send action, with an active sender:
const user = await milk.auth.getUser();
const receipt = await milk.email.send({
  to: user.email, subject: "Report", text: "Ready", idempotencyKey: "report/" + reportId
});
const file = await milk.storage.upload(input.files[0]);
image.src = await milk.storage.image(file.id);
const files = await milk.storage.list({ limit: 20 });
\`\`\`

Environment is "development" (milk dev), "preview" or "production".
Development and preview mail is simulated. Live mail allows "members" or "any".
Storage is "off", "personal" or "team". These methods reject with a MilkError. Render an error and support retry. Reuse an
idempotencyKey only for exactly the same message. Test receipt.simulated before claiming
delivery. The default recipients are app members. Files are personal or team-wide, up to
5 MiB each. Store ids in the database, never data URLs. Page with before set to the last
id. download(id) returns a Blob and remove(id) deletes a file. Show a loading state and
only request images when visible.
`;
