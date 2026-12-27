import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { registerAuth } from "../../apps/server/src/auth/index.ts";
import { migrate } from "../../apps/server/src/base/index.ts";
import { registerPublisher } from "../../apps/server/src/publisher/index.ts";
import { ApiErrorSchema, routes } from "../../packages/core/src/index.ts";
import { cluster } from "../auth/cluster.ts";

const random = () => randomBytes(32).toString("hex");

test("localhost CLI access follows invitation, grant, downgrade and removal", async t => {
  const pool = cluster(t);
  await migrate(pool);
  const app = new Hono();
  const publicOrigin = "http://localhost:3000";
  const bootstrapToken = random();
  const auth = registerAuth(app, { pool, publicOrigin, bootstrapToken, secret: random() });
  registerPublisher(app, {
    pool, publicOrigin, requireActor: auth.requireActor, requireAdmin: auth.requireAdmin,
    provisionDatabase: async () => assert.fail("No database declared"),
  });

  async function call(operation, headers, input, id = "", status = 200) {
    const { method, path } = routes[operation];
    const res = await app.request(path.replace(":slug", "notes").replace(/:(revisionId|userId)/, id), {
      method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(input),
    });
    assert.equal(res.status, status, operation);
    const data = await res.json();
    if (!res.ok) ApiErrorSchema.parse(data);
    const cookie = res.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
    return { data, session: { cookie, origin: publicOrigin } };
  }
  const join = (name, token) => call("join", { origin: publicOrigin }, {
    name, token, email: name + "@example.org", password: random(),
  });
  const { session: owner } = await join("owner", bootstrapToken);
  const editor = await join("editor", (await call("invite", owner, {})).data.token);
  const id = editor.data.user.id;
  const cli = await call("mintToken", editor.session, { name: "test" });
  const bearer = { authorization: "Bearer " + cli.data.token };
  const manifest = { app: "notes", frontend: "web" };
  const input = {
    manifest, source: { "milk.yaml": Buffer.from(JSON.stringify(manifest)).toString("base64") },
    assets: { "index.html": "YQ==" },
  };
  const initial = (await call("deploy", owner, input)).data;
  assert.equal(initial.url, publicOrigin + "/apps/notes");
  await call("checkout", bearer, undefined, "", 404);
  await call("grant", owner, { role: "editor" }, id);
  assert.deepEqual((await call("checkout", bearer)).data.source, input.source);
  const preview = (await call("deploy", bearer, { ...input, version: 1, preview: true })).data;
  assert.equal(preview.url, initial.url + "/preview/" + preview.revisionId);
  await call("promote", bearer, { version: 1 }, preview.revisionId, 403);
  await call("grant", owner, { role: "viewer" }, id);
  await call("checkout", bearer, undefined, "", 403);
  await call("promote", owner, { version: 1 }, preview.revisionId);
  await call("rollback", owner, { version: 2 }, initial.revisionId);
  assert.equal(await auth.roleFor("notes", id), "viewer");
  await call("remove", owner, {}, id);
  await call("detail", bearer, undefined, "", 404);
});
