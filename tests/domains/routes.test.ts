import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { migrate } from "../../apps/server/src/base/index.js";
import { compose } from "../../apps/server/src/composition/app.js";
import { settings } from "../../apps/server/src/composition/options.js";
import { hostname, proves } from "../../apps/server/src/domains/dns.js";
import { cluster } from "../auth/cluster.js";

const host = "milk.example.org";
const publicOrigin = "https://" + host;
const previous = "old.example.org";

test("options use explicit enablement, complete pairs and canonical origins", () => {
  const closed = { signup: false, google: false, email: false, domains: false };
  assert.deepEqual(settings({}, publicOrigin).options, closed);
  assert.deepEqual(settings({
    MILK_SIGNUP_ENABLED: "TRUE", GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: " ",
    RESEND_API_KEY: "key", MILK_EMAIL_FROM: "invalid", MILK_DOMAINS_ENABLED: "true", MILK_DOMAIN_TARGET: "127.0.0.1",
  }, publicOrigin).options, closed);
  assert.deepEqual(settings({
    MILK_SIGNUP_ENABLED: "true", GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "synthetic",
    RESEND_API_KEY: "synthetic", MILK_EMAIL_FROM: "team@example.org",
    MILK_DOMAINS_ENABLED: "true", MILK_DOMAIN_TARGET: host,
  }, publicOrigin).options, { signup: true, google: true, email: true, domains: true });
  for (const origin of ["http://" + previous, "https://user@" + previous, "https://" + previous + "/",
    publicOrigin, "https://" + previous + "?x", "https://" + previous + "#"]) {
    assert.equal(settings({ MILK_PREVIOUS_ORIGIN: origin }, publicOrigin).previousHost, undefined);
  }
});

test("public subdomains and exact TXT and CNAME proof", async () => {
  for (const name of ["example.org", "localhost", "10.0.0.1", "foo.bar.internal", "app.dev.local",
    "a..example.org", "-a.example.org", "x-.example.org", "*.example.org", "a.example.org.",
    "a.example.org:443", "a.example.org/path", "a@b.example.org", "a".repeat(64) + ".example.org"]) {
    assert.equal(hostname(name, true), undefined, name);
  }
  const alias = "app.example.org";
  assert.equal(hostname("App.Example.org", true), alias);
  const resolver = {
    async resolveTxt(name: string) {
      assert.equal(name, "_milk." + alias);
      return [["ab", "cd"], ["ef"]];
    },
    async resolveCname(name: string) {
      assert.equal(name, alias);
      return ["MILK.example.org."];
    },
  };
  assert.equal(await proves(resolver, alias, "abcd", host), true);
  assert.equal(await proves(resolver, alias, "abcdef", host), false);
  assert.equal(await proves(resolver, alias, "abcd", "example.org"), false);
  assert.equal(await proves({ ...resolver, async resolveTxt() { throw Error(); } }, alias, "abcd", host), false);
});

test("only safe previous portal GETs redirect and only Google top-level callback passes cross-site", async t => {
  const pool = cluster(t);
  await migrate(pool);
  process.env.MILK_PREVIOUS_ORIGIN = "https://" + previous;
  process.env.MILK_DOMAINS_ENABLED = "false";
  const app = compose({
    publicOrigin, secret: randomBytes(32).toString("hex"), bootstrapToken: undefined,
    crispyUrl: undefined, databaseUrl: "", port: 443, postgrestBin: "",
  }, pool, {
    async ready() { return true; }, async close() {}, async query() { assert.fail(); },
  });
  function request(name: string, path: string, method = "GET", headers = {}) {
    return app.request("https://" + name + path, { method, headers: { host: name, ...headers } });
  }
  const options = await request(host, "/api/options");
  assert.equal(options.status, 200);
  assert.deepEqual(Object.keys(await options.json()).sort(), ["domains", "email", "google", "signup"]);
  assert.equal((await request(host, "/api/apps/demo/domains")).status, 401);
  assert.equal((await request(host, "/api/apps/demo/domains", "GET", { authorization: "Bearer synthetic" })).status, 403);
  for (const path of ["/", "/apps/demo", "/studio/brief/", "/members", "/register"]) {
    const res = await request(previous, path);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), publicOrigin + path + "#");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    assert.equal(res.headers.get("set-cookie"), null);
  }
  for (const path of ["/join", "/api/me", "/_milk/frame", "/?token=x", "//evil.example.org", "/apps/x%2Fy",
    "/apps/demo/preview/a", "/apps/%64emo", "/random"]) {
    assert.equal((await request(previous, path)).status, 421, path);
  }
  for (const method of ["POST", "HEAD", "PUT", "DELETE"]) {
    assert.equal((await request(previous, "/", method)).status, 421);
  }
  assert.equal((await request(previous, "/", "GET", { origin: "https://evil.example.org" })).status, 421);
  assert.equal((await request(previous, "/", "GET", { authorization: "Bearer synthetic" })).status, 421);
  assert.equal((await request("x." + previous, "/", "GET", { "x-forwarded-host": host })).status, 421);
  const callback = "/api/auth/callback/google";
  const nav = { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
  // Without an OAuth state, either the identity handler or the normal 404 handles this request.
  assert.ok([302, 404].includes((await request(host, callback + "?error=access_denied", "GET", nav)).status));
  for (const path of ["/api/me", "/api/options", callback + "/", callback + "/other"]) {
    assert.equal((await request(host, path, "GET", nav)).status, 403);
  }
  for (const method of ["HEAD", "POST"]) assert.equal((await request(host, callback, method, nav)).status, 403);
  for (const extra of [{ "sec-fetch-mode": "cors" }, { "sec-fetch-dest": "iframe" },
    { authorization: "Bearer synthetic" }, { origin: "https://evil.example.org" }]) {
    assert.equal((await request(host, callback, "GET", { ...nav, ...extra })).status, 403);
  }
});
