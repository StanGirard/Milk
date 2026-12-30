import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { registerAuth } from "../../apps/server/src/auth/index.js";
import { migrate } from "../../apps/server/src/base/index.js";
import { registerPublisher } from "../../apps/server/src/publisher/index.js";
import { routes } from "../../packages/core/src/index.js";
import { cluster } from "../auth/cluster.js";

const execute = promisify(execFile);

test("milk status, checkout, transfer and delete against the publisher", async t => {
  const root = mkdtempSync(join(tmpdir(), "milk-lifecycle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pool = cluster(t);
  await migrate(pool);
  const app = new Hono();
  const requests: string[] = [];
  app.use("*", (c, next) => {
    requests.push(c.req.method + " " + c.req.path);
    return next();
  });
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const publicOrigin = "http://localhost:" + address.port;
  const bootstrapToken = randomUUID();
  const auth = registerAuth(app, { pool, publicOrigin, bootstrapToken, secret: randomUUID() });
  registerPublisher(app, {
    pool, publicOrigin, requireActor: auth.requireActor, requireAdmin: auth.requireAdmin,
    provisionDatabase: async () => assert.fail("No database declared"),
  });

  // Each member uses a separate device: one config directory per token.
  async function device(name: string, invite: string) {
    const post = async (path: string, body: object, cookie = "") => {
      const response = await fetch(publicOrigin + "/api/" + path, {
        method: "POST", body: JSON.stringify(body),
        headers: { origin: publicOrigin, cookie, "content-type": "application/json" },
      });
      assert.equal(response.status, 200, path);
      return response;
    };
    const joined = await post("join", { token: invite, name, email: name + "@example.org", password: randomUUID() });
    const cookie = joined.headers.getSetCookie()[0].split(";")[0];
    const { token } = routes.mintToken.output.parse(await (await post("tokens", { name: "test" }, cookie)).json());
    const env = { PATH: process.env.PATH, HOME: root, XDG_CONFIG_HOME: join(root, name) };
    async function milk(cwd: string, args: string[], error?: string, input?: string) {
      const command = execute(process.execPath,
        ["--import", import.meta.resolve("tsx"), resolve("packages/cli/src/index.ts"), ...args, "--json"], { cwd, env });
      command.child.stdin!.end(input);
      const result = await command.catch((failure: Error & { stdout: string }) => failure);
      const output = JSON.parse(result.stdout);
      assert.equal(output.error?.code, error, result.stdout);
      return output;
    }
    await milk(root, ["login", publicOrigin, "--token-stdin"], undefined, token);
    const invitation = async () => routes.invite.output.parse(await (await post("invites", {}, cookie)).json()).token;
    return { milk, invitation };
  }
  const owner = await device("owner", bootstrapToken);
  const heir = await device("heir", await owner.invitation());
  const project = join(root, "notes");
  await owner.milk(root, ["init", "notes"]);
  await owner.milk(project, ["deploy"]);

  await t.test("remote status and guarded checkout resume an exact draft and never switch to a newer one", async () => {
    const slug = "atelier";
    const dir = join(root, slug);
    await owner.milk(root, ["init", slug]);
    const page = join(dir, "web/index.html");
    writeFileSync(page, "<title>First</title>");
    const first = await owner.milk(dir, ["deploy", "--draft"]);
    const only = await owner.milk(root, ["status", slug]);
    assert.deepEqual([only.draft, only.revisionId, only.liveRevisionId, only.url], [true, first.revisionId, null, first.url]);
    writeFileSync(page, "<title>Second</title>");
    const second = await owner.milk(dir, ["deploy", "--draft"]);
    requests.length = 0;
    const choice = await owner.milk(root, ["status", slug]);
    assert.equal(choice.selectionRequired, true);
    assert.deepEqual(choice.drafts.map((d: { url: string }) => d.url).sort(), [first.url, second.url].sort());
    for (const key of ["revisionId", "url", "checkoutCommand", "review", "reviewUrl"]) assert.ok(!(key in choice));
    assert.deepEqual(requests, ["GET /api/apps/atelier"]);
    const apps = await owner.milk(root, ["apps"]);
    assert.equal(apps.apps.find((item: { slug: string }) => item.slug === slug).url, publicOrigin + "/studio/" + slug);
    requests.length = 0;

    const option = choice.drafts.find((d: { url: string }) => d.url === first.url);
    assert.equal(option.statusCommand, "milk status " + first.url + " --json");
    const selected = await owner.milk(root, option.statusCommand.split(" ").slice(1, -1));
    assert.equal(selected.reviewUrl, publicOrigin + "/studio/atelier?revision=" + first.revisionId);
    assert.equal(selected.review.studioUrl, selected.reviewUrl);
    assert.deepEqual([selected.review.state, selected.review.otherDrafts, selected.review.canApprove], ["draft", 1, true]);
    assert.equal(selected.checkoutCommand, "milk checkout " + first.url + " --if-revision " + first.revisionId);
    assert.deepEqual(await owner.milk(dir, ["status", selected.reviewUrl]), selected);
    assert.ok(requests.every(path => path === "GET /api/apps/atelier" || path === "GET /api/apps/atelier/review/" + first.revisionId));
    const command = selected.checkoutCommand.split(" ").slice(1);
    const occupied = await owner.milk(root, command, "EXISTS");
    assert.ok(occupied.error.message.includes(selected.checkoutCommand + " --into atelier-draft"));
    const checkout = await owner.milk(root, [...command, "--into", "chosen"]);
    assert.equal(checkout.revisionId, first.revisionId);
    const chosen = join(root, "chosen");
    assert.equal(readFileSync(join(chosen, "web/index.html"), "utf8"), "<title>First</title>");
    const local = await owner.milk(chosen, ["status"]);
    assert.equal(local.upToDate, true);
    assert.equal(local.checkout.previewId, first.revisionId);
    assert.equal(local.review.revisionId, first.revisionId);
    await owner.milk(root, ["checkout", slug, "--if-revision", first.revisionId, "--into", "wrong/folder"], "VERSION_CONFLICT");
    assert.ok(!existsSync(join(root, "wrong")));
    await owner.milk(chosen, ["promote", first.revisionId]);
    await owner.milk(root, ["status", first.url], "NOT_FOUND");
    await owner.milk(root, ["status", second.url], "NOT_FOUND");
    await owner.milk(root, [...command, "--into", "closed"], "NOT_FOUND");
    assert.ok(!existsSync(join(root, "closed")));

    const draftA = await owner.milk(chosen, ["deploy", "--draft"]);
    const draftB = await owner.milk(chosen, ["deploy", "--draft"]);
    const live = await owner.milk(root, ["status", slug]);
    assert.deepEqual([live.draft, live.revisionId, live.url, live.drafts.length], [false, first.revisionId, first.stableUrl, 2]);
    assert.equal(live.checkoutCommand, "milk checkout " + first.stableUrl + " --if-revision " + first.revisionId);
    const exact = await owner.milk(root, ["status", draftA.url]);
    assert.deepEqual([exact.liveRevisionId, exact.revisionId, exact.stableUrl], [first.revisionId, draftA.revisionId, first.stableUrl]);
    await owner.milk(chosen, ["promote", draftB.revisionId]);
    await owner.milk(root, [...live.checkoutCommand.split(" ").slice(1), "--into", "changed"], "VERSION_CONFLICT");
    await owner.milk(root, ["status", exact.reviewUrl], "NOT_FOUND");
    assert.ok(!existsSync(join(root, "changed")));
    assert.equal(readFileSync(page, "utf8"), "<title>Second</title>");
    await owner.milk(root, ["delete", slug, "--yes"]);
  });

  await t.test("remote status respects membership and gives viewers only the live app", async () => {
    await heir.milk(root, ["status", "notes"], "NOT_FOUND");
    const draft = await owner.milk(project, ["deploy", "--draft"]);
    await owner.milk(project, ["access", "organization"]);
    requests.length = 0;
    const seen = await heir.milk(root, ["status", draft.stableUrl]);
    assert.deepEqual([seen.url, seen.role, seen.version], [draft.stableUrl, "viewer", 1]);
    for (const key of ["checkoutCommand", "review", "drafts", "reviewUrl"]) assert.ok(!(key in seen));
    assert.ok(!JSON.stringify(seen).includes(draft.revisionId));
    await heir.milk(root, ["status", draft.url], "FORBIDDEN");
    assert.deepEqual(requests, ["GET /api/apps/notes", "GET /api/apps/notes"]);
    await owner.milk(project, ["access", "private"]);
  });

  await t.test("both commands state their effect and stop without --yes", async () => {
    requests.length = 0;
    const { error } = await owner.milk(root, ["delete", "notes"], "CONFIRMATION_REQUIRED");
    assert.match(error.message, /permanently deletes notes on http:\/\/localhost.*all its data.*--yes/);
    await owner.milk(root, ["transfer", "notes", "heir@example.org"], "CONFIRMATION_REQUIRED");
    await owner.milk(root, ["delete", "../notes", "--yes"], "INVALID_SLUG");
    await owner.milk(root, ["delete"], "USAGE");
    assert.deepEqual(requests, []);
  });

  await t.test("transfer finds an active member by email", async () => {
    const ownDraft = await owner.milk(project, ["deploy", "--draft"]);
    await heir.milk(root, ["transfer", "notes", "heir@example.org", "--yes"], "FORBIDDEN");
    await owner.milk(root, ["transfer", "notes", "nobody@example.org", "--yes"], "MEMBER_NOT_FOUND");
    assert.deepEqual(await owner.milk(root, ["transfer", "notes", "Heir@example.org", "--yes"]),
      { origin: publicOrigin, slug: "notes", owner: "heir@example.org" });
    const roles = async (who: typeof owner) => (await who.milk(root, ["apps"])).apps.map((item: { role: string }) => item.role);
    assert.deepEqual([await roles(owner), await roles(heir)], [["editor"], ["owner"]]);
    const editing = await owner.milk(root, ["status", ownDraft.url]);
    assert.deepEqual([editing.role, editing.review.canApprove, editing.review.canPublish], ["editor", false, true]);
    assert.match(editing.next, /owner/);
    await owner.milk(root, ["delete", "notes", "--yes"], "FORBIDDEN");
  });

  await t.test("delete unlinks a matching project, which can then publish afresh", async () => {
    await heir.milk(root, ["transfer", "notes", "owner@example.org", "--yes"]);
    assert.ok(JSON.parse(readFileSync(join(project, ".milk/link.json"), "utf8")).base);
    assert.deepEqual(await owner.milk(project, ["delete", "notes", "--yes"]),
      { origin: publicOrigin, slug: "notes", deleted: true, unlinked: true });
    await owner.milk(project, ["delete", "notes", "--yes"], "NOT_FOUND");
    assert.deepEqual((await owner.milk(root, ["apps"])).apps, []);
    const { version, preview } = await owner.milk(project, ["deploy"]);
    assert.deepEqual([version, preview], [1, false]);
    assert.equal((await owner.milk(root, ["delete", "notes", "--yes"])).unlinked, false);
  });
});
