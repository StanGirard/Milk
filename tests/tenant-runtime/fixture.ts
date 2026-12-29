import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { TestContext } from "node:test";
import { Hono } from "hono";
import { registerAuth } from "../../apps/server/src/auth/index.js";
import { mount } from "../../apps/server/src/connections/routes.js";
import { provisionDatabase } from "../../apps/server/src/data/index.js";
import { registerMcp } from "../../apps/server/src/mcp/index.js";
import { registerPublisher } from "../../apps/server/src/publisher/index.js";
import type { ServiceContext } from "../../apps/server/src/services/common.js";
import { registerServices, serviceContext } from "../../apps/server/src/services/index.js";
import { registerRuntime } from "../../apps/server/src/runtime/index.js";
import { provider } from "../connections/provider.js";
import { cluster } from "../data/cluster.js";

export const random = () => randomBytes(32).toString("hex");
const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64");

export function project(app: string) {
  const manifest = {
    app, frontend: "web", services: { database: { schema: "schema.yaml" } },
    connections: { directory: { connector: "directory@1", identity: "viewer", allow: ["lookup"] } },
  };
  return {
    manifest,
    source: {
      "milk.yaml": encode(manifest),
      "schema.yaml": encode({ tables: { notes: { visibility: "team", columns: { body: "text" } } } }),
      "milk/fixtures.json": encode({ directory: { lookup: { total: 42 } } }),
    },
    assets: {
      "index.html": "YQ==",
      "milk-cover.png": "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAAAIklEQVR4AWTIoQ0AAAwCwYbxukf39zVgCXzy5vC39DFRgQAAAP//LT/y5AAAAAZJREFUAwDEtgqnPMNOXAAAAABJRU5ErkJggg==",
    },
  };
}

export const query = { table: "notes", action: "select" } as const;
export const lookup = { alias: "directory", tool: "lookup", input: { q: "sample" } };

export async function fixture(t: TestContext, providers: Partial<Pick<ServiceContext, "resend" | "objects" | "createBucket" | "externalApi">> = {}) {
  const { owner: pool, api } = await cluster(t);
  const { open, state } = await provider(t);
  const app = new Hono();
  const publicOrigin = "https://milk.example";
  const bootstrapToken = random();
  const options = { pool, publicOrigin, secret: random(), bootstrapToken };
  const { requireActor, requireAdmin } = registerAuth(app, options);
  const deps = { ...options, requireActor, requireAdmin };
  const connections = mount(app, deps, open);
  registerPublisher(app, { ...deps, provisionDatabase, connectionStatus: connections.status, mcp: connections.shared });
  registerMcp(app, deps);
  const services = registerServices(app, { ...deps, mcp: connections.shared, ...providers });
  registerRuntime(app, { ...deps, connections, services, watch: api.watch, query: api.query });

  function session(cookie: string) {
    return async (path: string, method = "GET", body?: object, expected = 200, headers?: Record<string, string>) => {
      const response = await app.request(publicOrigin + "/api/" + path, {
        method, headers: { ...headers, cookie, origin: publicOrigin, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, expected, method + " " + path);
      return response.headers.get("content-type")?.includes("json") ? response.json() : response;
    };
  }

  async function join(name: string, token: string) {
    const response = await app.request(publicOrigin + "/api/join", {
      method: "POST", headers: { origin: publicOrigin, "content-type": "application/json" },
      body: JSON.stringify({ token, name, email: name + "@milk.example", password: random() }),
    });
    assert.equal(response.status, 200);
    const cookie = response.headers.getSetCookie().map(item => item.split(";")[0]).join("; ");
    const { user } = await response.json();
    return { id: user.id as string, request: session(cookie) };
  }
  const owner = await join("owner", bootstrapToken);
  const invite = async (name: string) => join(name, (await owner.request("invites", "POST", {})).token);
  return { app, pool, api, state, connections, owner, invite, jobContext: serviceContext({ ...deps, ...providers }) };
}
