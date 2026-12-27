import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { migrate } from "../../apps/server/src/base/index.js";
import { compose } from "../../apps/server/src/composition/app.js";
import { routes, type Operation, type Output } from "../../packages/core/src/index.js";
import { cluster } from "../auth/cluster.js";

const random = () => randomBytes(32).toString("hex");
const endpoint = "https://synthetic.example/mcp";
const connector = "crispy@1";
const tool = "crispy_find_tenders";

test("authorized app detail follows personal bindings and the current operator endpoint", async t => {
  const pool = cluster(t);
  // A nested pool checkout during detail would time out.
  pool.options.max = 1;
  pool.options.connectionTimeoutMillis = 3000;
  await migrate(pool);
  const publicOrigin = "https://milk.example";
  const secret = random();
  const bootstrapToken = random();
  const token = random();
  const memberToken = random();
  function server(crispyUrl: string) {
    return compose({
      publicOrigin, secret, bootstrapToken, crispyUrl, databaseUrl: "", port: 443, postgrestBin: "",
    }, pool, {
      async ready() { return true; },
      async close() {},
      async query() { assert.fail("No database declared"); },
    });
  }
  let app = server("");
  async function request<K extends Operation>(
    op: K, cookie: string, input?: object, expected = 200, userId = "",
  ) {
    const route = routes[op];
    const path = route.path.replace(":slug", "brief").replace(":connector", connector).replace(":userId", userId);
    const response = await app.request(publicOrigin + path, {
      method: route.method, body: JSON.stringify(input),
      headers: { cookie, origin: publicOrigin, host: "milk.example", "content-type": "application/json" },
    });
    assert.equal(response.status, expected, op);
    const text = await response.text();
    assert.ok(![secret, token, memberToken, endpoint, "ciphertext"].some(value => text.includes(value)));
    const data = response.ok ? route.output.parse(JSON.parse(text)) : undefined;
    return {
      data: data as Output<K>,
      cookie: response.headers.getSetCookie().map(item => item.split(";")[0]).join("; "),
    };
  }
  function join(name: string, invite: string) {
    return request("join", "", { token: invite, name, email: name + "@milk.example", password: random() });
  }
  const { cookie: owner } = await join("owner", bootstrapToken);
  const { cookie: member, data } = await join("member", (await request("invite", owner, {})).data.token);
  const id = data.user!.id;
  const recipe = { connector, identity: "viewer", allow: [tool] };
  const manifest = {
    app: "brief", frontend: "web", connections: {
      search: recipe, unknown: { ...recipe, connector: "crispy@2" }, unsupported: { ...recipe, allow: ["write"] },
    },
  };
  await request("deploy", owner, {
    manifest, source: { "milk.yaml": Buffer.from(JSON.stringify(manifest)).toString("base64") },
    assets: { "index.html": "YQ==" },
  });

  async function check(cookie: string, status: string, inactive = false) {
    const { data: detail } = await request("detail", cookie);
    assert.deepEqual(Object.fromEntries(detail.connections.map(c => [c.alias, c.status])), {
      search: status, unknown: "error", unsupported: "error",
    });
    const { data: personal } = await request("connections", cookie);
    assert.deepEqual(personal.connections.map(c => c.connector), status === "ready" ? [connector] : []);
    assert.deepEqual(personal.inactive ?? [], inactive ? [connector] : []);
    return detail;
  }
  const credentials = { token };
  assert.equal((await request("catalog", owner)).data.connectors[0].available, false);
  await check(owner, "disabled");
  await request("connect", owner, { credentials }, 503);
  app = server(endpoint);
  await check(owner, "disconnected");
  await request("connect", owner, { credentials });
  await check(owner, "ready");
  await request("detail", member, undefined, 404);
  await request("grant", owner, { role: "viewer" }, 200, id);
  const viewer = await check(member, "disconnected");
  assert.equal(viewer.role, "viewer");
  assert.deepEqual(viewer.members, []);
  assert.deepEqual(viewer.revisions, []);
  await request("connect", member, { credentials: { token: memberToken } });
  await check(member, "ready");
  await request("grant", owner, { role: "editor" }, 200, id);
  assert.equal((await check(member, "ready")).role, "editor");
  await request("disconnect", member, {});
  await check(member, "disconnected");
  await request("remove", owner, {}, 200, id);
  await request("detail", member, undefined, 404);
  await check(owner, "ready");

  app = server(endpoint + "/moved");
  await check(owner, "disconnected", true);
  assert.deepEqual((await request("connections", member)).data, { connections: [] });
  app = server("");
  await check(owner, "disabled", true);
  app = server(endpoint);
  await check(owner, "ready");
  app = server("");
  await request("disconnect", owner, {});
  await check(owner, "disabled");
  app = server(endpoint);
  await check(owner, "disconnected");
});
