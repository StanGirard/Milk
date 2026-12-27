import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { registerAuth } from "../../apps/server/src/auth/index.ts";
import { migrate } from "../../apps/server/src/base/index.ts";
import { registerPublisher } from "../../apps/server/src/publisher/index.ts";
import { cluster } from "../auth/cluster.ts";

const random = () => randomBytes(32).toString("hex");

export async function publisher(t, publicOrigin) {
  const pool = cluster(t);
  await migrate(pool);
  const app = new Hono();
  const bootstrapToken = random();
  const auth = registerAuth(app, { pool, publicOrigin, bootstrapToken, secret: random() });
  registerPublisher(app, {
    pool, publicOrigin, requireActor: auth.requireActor, requireAdmin: auth.requireAdmin,
    provisionDatabase: async () => assert.fail("No database declared"),
  });
  const join = (name, token = bootstrapToken) => ({
    name, token, email: random() + "@example.org", password: random(),
  });
  return { app, join };
}

export function project(app, name, covers = {}) {
  const manifest = { app, name, frontend: "web" };
  const assets = { "index.html": "YQ==", ...covers };
  const source = { "milk.yaml": Buffer.from(JSON.stringify(manifest)).toString("base64") };
  for (const [path, bytes] of Object.entries(assets)) source["web/" + path] = bytes;
  return { manifest, source, assets };
}
