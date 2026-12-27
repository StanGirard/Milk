import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { TestContext } from "node:test";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { registerAuth } from "../../apps/server/src/auth/index.js";
import { migrate } from "../../apps/server/src/base/index.js";
import { registerIdentity } from "../../apps/server/src/identity/index.js";
import { cluster } from "../auth/cluster.js";

export const origin = "https://milk.example";
export const owner = "owner@milk.example";
export const clientId = "synthetic-client";
const localFetch = globalThis.fetch;
const random = () => randomBytes(32).toString("hex");

export function cookies(res: Response) {
  return res.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
}

export async function portal(t: TestContext) {
  const pool = cluster(t);
  await migrate(pool);
  const organizations = Boolean((await pool.query("SELECT to_regclass('milk.organizations') AS org")).rows[0].org);
  const options = { pool, publicOrigin: origin, secret: random(), bootstrapToken: random() };

  async function listen(signup: boolean, configured = true) {
    // node:test isolates this file. Snapshot synthetic settings at registration.
    process.env.GOOGLE_CLIENT_ID = configured ? clientId : "";
    process.env.GOOGLE_CLIENT_SECRET = configured ? random() : "";
    process.env.MILK_SIGNUP_ENABLED = String(signup);
    process.env.RESEND_API_KEY = configured ? random() : "";
    process.env.MILK_EMAIL_FROM = "invites@milk.example";
    process.env.MILK_EMAIL_ENDPOINT = "https://mail.example/emails";
    const app = new Hono();
    const auth = registerAuth(app, options);
    registerIdentity(app, { ...options, ...auth });
    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = "http://127.0.0.1:" + address.port;
    return (path: string, input?: object, cookie = "", source = origin) => localFetch(base + path, {
      method: input ? "POST" : "GET", redirect: "manual", body: JSON.stringify(input),
      headers: input ? { origin: source, cookie, "content-type": "application/json" }
        : { cookie, "sec-fetch-site": "cross-site" },
    });
  }

  const request = await listen(true);
  async function bootstrap() {
    const response = await request("/api/join", {
      name: "Owner", email: owner, password: random(), token: options.bootstrapToken,
    });
    assert.equal(response.status, 200);
    return cookies(response);
  }
  return { request, bootstrap, listen, pool, organizations };
}
