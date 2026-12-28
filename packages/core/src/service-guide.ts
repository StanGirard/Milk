// Shared by the agent-facing CLI and MCP guides.
export const serviceGuide = `## Resend, files and scheduled jobs

Request services in milk.yaml. The owner connects Resend and S3 in Studio → Services.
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
const user = await milk.auth.getUser();
const receipt = await milk.email.send({
  to: user.email, subject: "Report", text: "Ready", idempotencyKey: "report/" + reportId
});
const file = await milk.storage.upload(input.files[0]);
image.src = await milk.storage.image(file.id);
const files = await milk.storage.list({ limit: 20 });
\`\`\`

These methods reject with a MilkError. Render an error and support retry. Reuse an
idempotencyKey only for exactly the same message. Test receipt.simulated before claiming
delivery. The default recipients are app members. Files are personal or team-wide, up to
5 MiB each. Store ids in the database, never data URLs. Page with before set to the last
id. download(id) returns a Blob and remove(id) deletes a file. Show a loading state and
only request images when visible.
`;
