import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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

test("milk transfer and milk delete against the publisher", async t => {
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
    await heir.milk(root, ["transfer", "notes", "heir@example.org", "--yes"], "forbidden");
    await owner.milk(root, ["transfer", "notes", "nobody@example.org", "--yes"], "MEMBER_NOT_FOUND");
    assert.deepEqual(await owner.milk(root, ["transfer", "notes", "Heir@example.org", "--yes"]),
      { origin: publicOrigin, slug: "notes", owner: "heir@example.org" });
    const roles = async (who: typeof owner) => (await who.milk(root, ["apps"])).apps.map((item: { role: string }) => item.role);
    assert.deepEqual([await roles(owner), await roles(heir)], [["editor"], ["owner"]]);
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
