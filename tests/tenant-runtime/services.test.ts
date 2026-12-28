import assert from "node:assert/strict";
import { test } from "node:test";
import { ServiceError } from "../../apps/server/src/services/common.js";
import { resend } from "../../apps/server/src/services/resend.js";
import { fixture, project, random } from "./fixture.js";

function bundle(visibility = "personal", slug = "gallery") {
  const input = project(slug);
  const manifest = { ...input.manifest, services: { ...input.manifest.services, email: true, storage: { visibility } } };
  return { ...input, manifest, source: { ...input.source, "milk.yaml": Buffer.from(JSON.stringify(manifest)).toString("base64") } };
}
const path = "apps/gallery/";
const call = (revisionId: string, op: string, args: object = {}) => ({ revisionId, request: { id: "service", op, args } });
const mail = { to: "owner@milk.example", subject: "Rapport", text: "Synthétique", idempotencyKey: "report/1" };
const sender = { from: "team@demo.example", name: "Team Milk", recipients: "members" };
const image = { type: "image/png", name: "Test.png", base64: project("gallery").assets["milk-cover.png"] };

test("Resend domains, owner settings, private credentials, idempotent delivery and preview isolation", async t => {
  const key = "re_" + random();
  const deliveries: object[] = [];
  let refuse = false;
  const { owner, invite, pool } = await fixture(t, { resend: {
    async domains(value) {
      assert.equal(value, key);
      return { restricted: false, domains: [{ name: "demo.example", verified: true }, { name: "other.example", verified: false }] };
    },
    async send(value, id, from, message) {
      assert.equal(value, key);
      assert.equal(from, "Team Milk <team@demo.example>");
      deliveries.push({ id, from, message });
      if (refuse) throw new ServiceError(502, "RESEND_UNAVAILABLE");
    },
  } });
  const admin = owner.request;
  const editor = await invite("editor");
  const { revisionId } = await admin("deploy", "POST", bundle());
  await admin(path + "members/" + editor.id, "PUT", { role: "editor" });
  const capabilities = async (revision = revisionId) => (await admin(path + "runtime", "POST", call(revision, "services.status"))).data;
  assert.deepEqual(await capabilities(), { environment: "production", email: "off", storage: "off" });
  const send = (args = mail) => admin(path + "runtime", "POST", call(revisionId, "email.send", args));
  assert.equal((await send()).error.code, "SERVICE_DISABLED");
  await editor.request(path + "email", "PUT", { ...sender, key }, 403);
  await admin(path + "email", "PUT", { ...sender, key, from: "x@other.example" }, 400);
  assert.equal((await admin(path + "email/domains", "POST", { key })).domains.length, 2);
  await admin(path + "email", "PUT", { ...sender, key });
  await admin(path + "email", "PUT", sender);
  assert.deepEqual((await admin(path + "services")).email.settings, sender);
  assert.deepEqual(await capabilities(), { environment: "production", email: "members", storage: "off" });
  assert.equal((await editor.request(path + "services")).email.settings, undefined);
  const saved = (await pool.query("select * from milk.app_services")).rows;
  assert.ok(saved[0].ciphertext);
  assert.ok(!JSON.stringify(saved).includes(key));
  const options = { ...mail, to: "outside@demo.example" };
  assert.equal((await send(options)).error.code, "RECIPIENT_DENIED");
  const draft = await admin("deploy", "POST", { ...bundle(), version: 1, mode: "draft" });
  const simulated = await admin(path + "runtime", "POST", call(draft.revisionId, "email.send", mail));
  assert.equal(simulated.data.simulated, true);
  assert.deepEqual(await capabilities(draft.revisionId), { environment: "preview", email: "simulated", storage: "personal" });
  assert.equal(deliveries.length, 0);
  const [a, b] = await Promise.all([send(), send()]);
  const first = a.data ?? b.data;
  assert.equal(first.simulated, false);
  assert.equal((await send()).data.id, first.id);
  assert.equal(deliveries.length, 1);
  assert.equal((await send({ ...mail, text: "Changed" })).error.code, "IDEMPOTENCY_CONFLICT");
  await admin(path + "email/test", "POST", {});
  assert.equal(deliveries.length, 2);
  assert.equal((await admin(path + "services")).email.sent, 2);
  await admin(path + "services", "PATCH", { service: "email", enabled: false });
  assert.equal((await send()).error.code, "SERVICE_DISABLED");
  assert.equal((await capabilities()).email, "off");
  await admin(path + "email", "PUT", { ...sender, recipients: "any" });
  refuse = true;
  const retry = { ...options, idempotencyKey: "retry" };
  assert.equal((await send(retry)).error.code, "RESEND_UNAVAILABLE");
  refuse = false;
  assert.equal((await send(retry)).ok, true);
  assert.deepEqual(deliveries[2], deliveries[3]);
  const history = JSON.stringify((await pool.query("select * from milk.mail_events")).rows);
  for (const excluded of [key, mail.subject, mail.text, mail.to, retry.to, mail.idempotencyKey]) assert.ok(!history.includes(excluded));
  assert.ok(!JSON.stringify(await admin(path + "audit")).includes(key));
  await admin(path + "transfer", "POST", { userId: editor.id });
  assert.equal((await editor.request(path + "services")).email.configured, false);
  await editor.request(path + "services", "PATCH", { service: "email", enabled: true }, 409);
});

test("organization Resend profiles keep recipient scope, rotate once, and revoke linked apps together", async t => {
  const keys = ["re_" + random(), "re_" + random()];
  const used: number[] = [];
  const { app, owner, invite, pool } = await fixture(t, { resend: {
    async domains(value) {
      assert.ok(keys.includes(value));
      return { restricted: false, domains: [{ name: "demo.example", verified: true }] };
    },
    async send(key, _id, from) {
      assert.equal(from, "Team Milk <team@demo.example>");
      used.push(keys.indexOf(key));
    },
  } });
  const admin = owner.request;
  const member = (await invite("member")).request;
  const initial = { ...sender, key: keys[0] };
  await member("senders", "POST", initial, 403);
  await member("senders/domains", "POST", { key: keys[0] }, 403);
  await admin("senders", "POST", { ...initial, from: "team@invalid.example" }, 400);
  await admin("senders", "POST", initial);
  await admin("senders", "POST", initial, 409);
  const [profile] = (await member("senders")).senders;
  const { senderId } = profile;
  const route = "senders/" + senderId;
  assert.deepEqual(profile, { senderId, ...sender });
  const { token } = await admin("tokens", "POST", { name: "Build agent" });
  const cli = await app.request("https://milk.example/api/senders", { headers: { authorization: "Bearer " + token } });
  assert.equal(cli.status, 403);
  await admin("organizations", "POST", { name: "Other workspace" });
  assert.deepEqual((await admin("senders")).senders, []);
  await admin("deploy", "POST", bundle("personal", "isolated"));
  await admin("apps/isolated/email", "PUT", { senderId }, 404);
  await admin(route, "DELETE", {}, 404);
  await admin(route, "PUT", { key: keys[1] }, 404);
  await admin("organizations/default/switch", "POST", {});
  await member(route, "DELETE", {}, 403);
  await admin("deploy", "POST", bundle("personal", "reports"));
  const { revisionId } = await member("deploy", "POST", bundle());
  const send = (args = mail) => member(path + "runtime", "POST", call(revisionId, "email.send", args));
  await admin("apps/reports/email", "PUT", { senderId });
  await member(path + "email", "PUT", { senderId, recipients: "any" }, 400);
  await member(path + "email", "PUT", { senderId, ...initial }, 400);
  await member(path + "email", "PUT", { senderId });
  await member(path + "email/domains", "POST", {}, 409);
  await member(path + "email", "PUT", { ...sender, recipients: "any" }, 409);
  assert.equal((await member(path + "guests")).ready, false);
  assert.equal((await send({ ...mail, to: "other@example.org" })).error.code, "RECIPIENT_DENIED");
  await member(path + "email/test", "POST", {});
  assert.deepEqual(used, [0]);
  assert.deepEqual((await admin("senders")).senders, [{ ...profile, uses: 2, attempts: 1 }]);
  await member(route, "PUT", { key: keys[1] }, 403);
  await admin(route, "PUT", { key: keys[1] });
  await admin("apps/reports/email/test", "POST", {});
  await member(path + "email/test", "POST", {});
  assert.deepEqual(used, [0, 1, 1]);
  const all = JSON.stringify((await pool.query(`select settings,ciphertext from milk.team_senders
    union all select settings,ciphertext from milk.app_services`)).rows);
  for (const key of keys) assert.ok(!all.includes(key));
  await pool.query("update milk.mail_events set attempts=498 where actor_id=$1", [owner.id]);
  await member(path + "email/test", "POST", {}, 429);
  await admin(route, "DELETE", {});
  assert.equal((await member(path + "services")).email.configured, false);
  assert.equal((await admin("apps/reports/services")).email.enabled, false);
  await member(path + "email", "PUT", { senderId }, 404);
  assert.equal((await send()).error.code, "SERVICE_DISABLED");
  await admin("senders", "POST", { ...initial, recipients: "any" });
  const replacement = (await member("senders")).senders[0].senderId;
  assert.notEqual(replacement, senderId);
  assert.equal((await member(path + "services")).email.configured, false);
  await member(path + "email", "PUT", { senderId: replacement });
  assert.equal((await member(path + "guests")).ready, true);
  assert.equal((await send({ ...mail, to: "other@example.org" })).ok, true);
  await admin("senders/" + replacement, "DELETE", {});
  assert.equal((await member(path + "guests")).ready, false);
});

test("personal and team files, cursor, permissions, preview cleanup and private S3 rotation", async t => {
  const bucket = new Map<string, Buffer>();
  const credentials = { accessKeyId: random(), secretAccessKey: random() };
  const s3 = { provider: "s3", endpoint: "https://objects.example", bucket: "photos", region: "auto" };
  const { owner, invite, pool } = await fixture(t, { objects: async (settings, keys, app, id, method, content) => {
    assert.deepEqual(keys, credentials);
    const path = [settings.bucket, app, id].join("/");
    if (method === "PUT") bucket.set(path, content!);
    if (method === "GET") return bucket.get(path)!;
    if (method === "DELETE") bucket.delete(path);
    return Buffer.alloc(0);
  } });
  const admin = owner.request;
  const viewer = await invite("reader");
  const { revisionId } = await admin("deploy", "POST", bundle());
  await admin(path + "audience", "PUT", { organization: true });
  const runtime = (op: string, args: object = {}, revision = revisionId, actor = admin) =>
    actor(path + "runtime", "POST", call(revision, "storage." + op, args));
  await viewer.request(path + "services", "GET", undefined, 403);
  assert.equal((await runtime("list")).error.code, "SERVICE_DISABLED");
  await admin(path + "storage", "PUT", { provider: "milk" });
  assert.equal((await runtime("upload", { ...image, base64: "YWJj" })).error.code, "INVALID_FILE");
  const first = (await runtime("upload", image)).data;
  const note = (await runtime("upload", { name: "note.txt", type: "text/plain", base64: "YWJj" })).data;
  assert.deepEqual((await runtime("list", { limit: 1, imagesOnly: true })).data, [first]);
  assert.deepEqual((await runtime("list", { limit: 1 })).data, [note]);
  assert.equal((await runtime("remove", { id: note.id })).ok, true);
  const last = (await runtime("upload", image)).data;
  assert.deepEqual((await runtime("list", { limit: 1 })).data, [last]);
  assert.deepEqual((await runtime("list", { before: last.id })).data, [first]);
  assert.equal((await runtime("get", { id: first.id })).data.base64, image.base64);
  assert.deepEqual((await runtime("list", {}, revisionId, viewer.request)).data, []);
  assert.equal((await runtime("get", { id: first.id }, revisionId, viewer.request)).error.code, "FILE_NOT_FOUND");
  assert.equal((await admin(path + "services")).storage.files, 2);
  await admin(path + "storage", "PUT", { ...s3, ...credentials, endpoint: "http://objects.example" }, 400);
  await admin(path + "storage", "PUT", { ...s3, ...credentials });
  assert.deepEqual((await admin(path + "services")).storage.settings, s3);
  assert.equal(bucket.size, 0);
  const draft = await admin("deploy", "POST", { ...bundle("team"), version: 1, mode: "draft" });
  assert.equal((await runtime("upload", image, draft.revisionId)).ok, true);
  assert.equal(bucket.size, 0);
  await admin("revisions/" + draft.revisionId + "/promote", "POST", { version: 1 });
  assert.equal((await pool.query("select from milk.files where preview_id is not null")).rowCount, 0);
  assert.deepEqual((await runtime("list", {}, draft.revisionId)).data, []);
  // A stopped process can leave an invisible reservation after a PUT. It
  // must not pin the bucket or the quota forever. Current PUTs still count.
  const interrupted = async () => (await pool.query<{ id: string }>(`
    insert into milk.files (app_id,actor_id,visibility,name,type,size,provider,checksum,ready)
    select app_id,actor_id,'team','pending','text/plain',1,'s3','pending',false
    from milk.files where id=$1 returning id`, [first.id])).rows[0].id;
  const age = (id: string) => pool.query("update milk.files set created_at=now()-interval '2 hours' where id=$1", [id]);
  const stale = await interrupted();
  const recent = await interrupted();
  await age(stale);
  await admin(path + "storage", "PUT", { provider: "milk" }, 409);
  const file = (await runtime("upload", image, draft.revisionId)).data;
  assert.deepEqual((await pool.query("select id from milk.files where not ready")).rows, [{ id: recent }]);
  await age(recent);
  assert.equal(bucket.size, 1);
  assert.deepEqual((await runtime("list", {}, draft.revisionId, viewer.request)).data, [file]);
  await age(file.id);
  const target = { id: file.id };
  assert.equal((await runtime("get", target, draft.revisionId, viewer.request)).data.base64, image.base64);
  assert.equal((await runtime("remove", target, draft.revisionId, viewer.request)).error.code, "FILE_NOT_FOUND");
  await admin(path + "storage", "PUT", { provider: "milk" }, 409);
  await admin(path + "storage", "DELETE");
  assert.equal((await runtime("list", {}, draft.revisionId)).error.code, "SERVICE_DISABLED");
  await admin(path + "storage", "PUT", { ...s3, ...credentials, bucket: "other" }, 409);
  await admin(path + "storage", "PUT", { ...s3, ...credentials });
  assert.equal((await runtime("remove", target, draft.revisionId)).ok, true);
  assert.equal(bucket.size, 0);
  await admin(path + "storage", "PUT", { provider: "milk" });
  assert.equal((await admin(path + "services")).storage.files, 2);
  assert.equal((await pool.query("select from milk.files where not ready")).rowCount, 0);
});

test("Resend transport pins endpoints, paginates, respects sending-only keys and maps safe errors", async () => {
  const key = "re_" + random();
  const calls: string[] = [];
  const client = resend(async (input, init) => {
    const url = String(input);
    calls.push(url);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Authorization"), "Bearer " + key);
    assert.equal(init?.redirect, "error");
    if (url.endsWith("/emails")) {
      assert.equal(headers.get("Idempotency-Key"), "milk/test");
      assert.deepEqual(JSON.parse(String(init?.body)), { from: sender.from, to: [mail.to], subject: mail.subject, text: mail.text });
      return Response.json({ id: "sent" });
    }
    const first = calls.length === 1;
    return Response.json({ has_more: first, data: [{ id: "test", name: "demo.example", status: "verified",
      capabilities: { sending: first ? "enabled" : "disabled" } }] });
  });
  assert.deepEqual((await client.domains(key)).domains.map(d => d.verified), [true, false]);
  await client.send(key, "test", sender.from, mail);
  assert.deepEqual(calls, ["https://api.resend.com/domains?limit=100",
    "https://api.resend.com/domains?limit=100&after=test", "https://api.resend.com/emails"]);
  const denied = (name: string, status = 401) => resend(async () =>
    Response.json({ name, message: "private " + key }, { status }));
  assert.deepEqual(await denied("restricted_api_key").domains(key), { domains: [], restricted: true });
  await assert.rejects(denied("invalid_api_key").domains(key), { code: "RESEND_KEY" });
  await assert.rejects(denied("restricted_api_key", 403).domains(key), { code: "RESEND_KEY_INACTIVE" });
  await assert.rejects(denied("suspended_api_key", 403).domains(key), { code: "RESEND_KEY_SUSPENDED" });
  for (const [status, name, code] of [
    [403, "validation_error", "RESEND_SENDER"],
    [409, "concurrent_idempotent_requests", "EMAIL_IN_PROGRESS"],
    [409, "invalid_idempotent_request", "IDEMPOTENCY_CONFLICT"],
    [429, "daily_quota_exceeded", "RESEND_DAILY_LIMIT"],
    [429, "monthly_quota_exceeded", "RESEND_MONTHLY_LIMIT"],
    [429, "rate_limit_exceeded", "RESEND_LIMIT"],
    [503, "internal_server_error", "RESEND_UNAVAILABLE"],
  ] as const) {
    await assert.rejects(denied(name, status).send(key, "test", sender.from, mail),
      (error: unknown) => error instanceof ServiceError && error.code === code && error.message === code);
  }
});

test("an organization S3 bucket shares keys, isolates objects per app and supports rotation and reconnection", async t => {
  const keys = { accessKeyId: random(), secretAccessKey: random() };
  const next = { accessKeyId: random(), secretAccessKey: random() };
  const s3 = { provider: "s3", endpoint: "https://objects.example", bucket: "private-assets", region: "auto" };
  const objects = new Map<string, Buffer>();
  let last: string | undefined;
  const { owner, invite, pool, app } = await fixture(t, { objects: async (_settings, keys, id, file, method, content) => {
    const path = id + "/" + file;
    last = keys.accessKeyId;
    if (method === "PUT") objects.set(path, content!);
    if (method === "GET") return objects.get(path)!;
    if (method === "DELETE") objects.delete(path);
    return Buffer.alloc(0);
  } });
  const admin = owner.request;
  const editor = (await invite("builder")).request;
  await editor("buckets", "POST", { ...s3, ...keys }, 403);
  await admin("buckets", "POST", { ...s3, ...keys });
  await admin("buckets", "POST", { ...s3, ...keys }, 409);
  assert.equal(objects.size, 0);
  const { buckets: [shared] } = await editor("buckets");
  const { bucketId } = shared;
  assert.deepEqual(shared, { ...s3, bucketId });
  const ref = { provider: "team", bucketId };
  const link = "buckets/" + bucketId;
  const { token } = await admin("tokens", "POST", { name: "Agent" });
  assert.equal((await app.request("https://milk.example/api/buckets", { headers: { authorization: "Bearer " + token } })).status, 403);
  await editor(link, "PUT", next, 403);
  await editor(link, "DELETE", {}, 403);
  const { revisionId: a } = await admin("deploy", "POST", bundle("team", "one"));
  const { revisionId: b } = await editor("deploy", "POST", bundle("team", "two"));
  await admin("apps/one/storage", "PUT", ref);
  await editor("apps/two/storage", "PUT", ref);
  assert.equal((await admin("buckets")).buckets[0].uses, 2);
  assert.equal((await editor("apps/two/services")).storage.settings.bucketId, bucketId);
  const first = (await admin("apps/one/runtime", "POST", call(a, "storage.upload", image))).data;
  assert.ok(last === keys.accessKeyId);
  assert.equal((await editor("apps/two/runtime", "POST", call(b, "storage.get", { id: first.id }))).error.code, "FILE_NOT_FOUND");
  const second = (await editor("apps/two/runtime", "POST", call(b, "storage.upload", image))).data;
  assert.equal(new Set([...objects.keys()].map(s => s.split("/")[0])).size, 2);
  await admin(link, "PUT", next);
  const get = () => editor("apps/two/runtime", "POST", call(b, "storage.get", { id: second.id }));
  last = undefined;
  assert.deepEqual((await get()).data.base64, image.base64);
  assert.ok(last === next.accessKeyId);
  await admin("organizations", "POST", { name: "Other" });
  assert.deepEqual((await admin("buckets")).buckets, []);
  await admin("deploy", "POST", bundle("team", "three"));
  await admin("apps/three/storage", "PUT", ref, 404);
  await admin(link, "DELETE", {}, 404);
  await admin("organizations/default/switch", "POST", {});
  const metadata = JSON.stringify((await pool.query(`
    select to_jsonb(t) from milk.team_buckets t union all select to_jsonb(s) from milk.app_services s
    union all select to_jsonb(e) from milk.audit e`)).rows);
  assert.ok([...Object.values(keys), ...Object.values(next)].every(secret => !metadata.includes(secret)));
  await admin(link, "DELETE", {});
  assert.equal((await get()).error.code, "SERVICE_DISABLED");
  assert.equal(objects.size, 2);
  await editor("apps/two/storage", "PUT", { provider: "milk" }, 409);
  await admin("buckets", "POST", { ...s3, ...keys });
  const replacement = (await editor("buckets")).buckets[0].bucketId;
  assert.notEqual(replacement, bucketId);
  await editor("apps/two/storage", "PUT", { ...ref, bucketId: replacement });
  assert.equal((await get()).data.base64, image.base64);
  assert.ok(last === keys.accessKeyId);
});

test("named sender and S3 credentials resolve by reference in both scopes and a failed rotation leaves delivery working", async t => {
  const values = ["re_" + random(), "re_" + random(), "re_" + random()];
  const pairs = values.map(() => ({ accessKeyId: random(), secretAccessKey: random() }));
  const files = new Map<string, Buffer>();
  const attempts: number[] = [];
  let last = -1;
  const { owner, invite, pool } = await fixture(t, {
    resend: {
      async domains(key) {
        return { restricted: false, domains: [{ name: "demo.example", verified: values.includes(key) }] };
      },
      async send(key) { attempts.push(values.indexOf(key)); },
    },
    objects: async (_s, pair, prefix, id, method, content) => {
      last = pairs.findIndex(p => p.accessKeyId === pair.accessKeyId && p.secretAccessKey === pair.secretAccessKey);
      if (last < 0) throw new ServiceError(400, "S3_ACCESS");
      const path = prefix + "/" + id;
      if (method === "PUT") files.set(path, content!);
      if (method === "GET") return files.get(path)!;
      if (method === "DELETE") files.delete(path);
      return Buffer.alloc(0);
    },
  });
  const admin = owner.request;
  const member = (await invite("builder")).request;
  const { revisionId } = await member("deploy", "POST", bundle());
  const s3 = { provider: "s3", endpoint: "https://objects.example", bucket: "private-assets", region: "auto" };
  const secret = async (name: string, value: unknown, app?: string) => {
    const client = app ? member : admin;
    await client("secrets", "POST", { app, name, value });
    const data = app ? await client(path + "config") : (await client("integrations")).management;
    const { id, revision } = data.secrets.find((row: { name: string }) => row.name === name);
    return { id, revision };
  };
  const mailRef = await secret("POSTE", values[0]);
  const bucketRef = await secret("ARCHIVES", pairs[0]);
  const senderRef = { secret: mailRef };
  assert.equal((await admin("senders/domains", "POST", senderRef)).domains.length, 1);
  await admin("senders", "POST", { ...sender, ...senderRef });
  await admin("buckets", "POST", { ...s3, secret: bucketRef });
  await member(path + "email", "PUT", { ...sender, ...senderRef }, 404);
  await member(path + "storage", "PUT", { ...s3, secret: bucketRef }, 404);
  const { senders: [shared] } = await member("senders");
  const { buckets: [teamBucket] } = await member("buckets");
  await member(path + "email", "PUT", { senderId: shared.senderId });
  await member(path + "storage", "PUT", { provider: "team", bucketId: teamBucket.bucketId });
  const run = async (index: number) => {
    await member(path + "email/test", "POST", {});
    assert.equal(attempts.at(-1), index);
    const upload = await member(path + "runtime", "POST", call(revisionId, "storage.upload", image));
    assert.equal(upload.ok, true, upload.error?.code);
    assert.equal(last, index);
  };
  await run(0);
  await admin("secrets/" + mailRef.id, "PUT", { revision: mailRef.revision, value: "re_" + random() }, 400);
  await admin("secrets/" + bucketRef.id, "PUT", { revision: bucketRef.revision,
    value: { ...pairs[1], secretAccessKey: random() } }, 400);
  await run(0);
  await admin("secrets/" + mailRef.id, "PUT", { revision: mailRef.revision, value: values[1] });
  await admin("secrets/" + bucketRef.id, "PUT", { revision: bucketRef.revision, value: pairs[1] });
  await run(1);
  const personal = await secret("POSTE", values[2], "gallery");
  const personalBucket = await secret("ARCHIVES", pairs[2], "gallery");
  await member(path + "email", "PUT", { ...sender, secret: personal });
  await member(path + "email", "PUT", sender);
  await member(path + "storage", "PUT", { ...s3, secret: personalBucket });
  await run(2);
  const log = JSON.stringify([await member(path + "config"), await admin("integrations"), await admin("senders"),
    await admin("buckets"), ...await Promise.all(["team_senders", "team_buckets", "app_services", "secrets", "audit"]
      .map(async table => (await pool.query("select * from milk." + table)).rows))]);
  assert.ok([...values, ...pairs.flatMap(pair => Object.values(pair))].every(v => !log.includes(v)));
  await member(path + "email", "DELETE", {});
  await member(path + "storage", "DELETE", {});
  for (const { id, revision } of [personal, personalBucket]) {
    await member("secrets/" + id, "DELETE", { app: "gallery", revision });
  }
});

test("project grants restrict native services, reject stale changes and preserve objects across a disconnect", async t => {
  const objects = new Map<string, Buffer>();
  let sent = 0;
  const { owner, invite, pool } = await fixture(t, {
    resend: {
      async domains() { return { restricted: false, domains: [{ name: "demo.example", verified: true }] }; },
      async send() { sent++; },
    },
    objects: async (_settings, _keys, prefix, file, method, content) => {
      const key = prefix + "/" + file;
      if (method === "PUT") objects.set(key, content!);
      if (method === "GET") return objects.get(key)!;
      if (method === "DELETE") objects.delete(key);
      return Buffer.alloc(0);
    },
  });
  const admin = owner.request;
  const first = await invite("first");
  const second = await invite("second");
  const author = first.request;
  const { revisionId } = await author("deploy", "POST", bundle());
  await author("deploy", "POST", bundle("personal", "other"));
  await second.request("deploy", "POST", bundle("personal", "separate"));
  const projects = (await admin("senders?manage=1")).projects;
  assert.equal(projects.length, 3);
  const target = (slug: string) => {
    const { id, ownerId } = projects.find((p: { slug: string }) => p.slug === slug);
    return { id, ownerId };
  };
  const gallery = target("gallery");
  const other = target("other");
  const allowed = [gallery];
  const initial = { ...sender, recipients: "any", key: "re_" + random(), allowed };
  await admin("senders", "POST", { ...initial, allowed: [gallery, gallery] }, 400);
  await admin("senders", "POST", { ...initial, allowed: [{ ...gallery, ownerId: second.id }] }, 409);
  await admin("senders", "POST", initial);
  const s3 = { provider: "s3", endpoint: "https://objects.example", bucket: "photos",
    region: "auto", accessKeyId: random(), secretAccessKey: random() };
  await admin("buckets", "POST", { ...s3, allowed });
  const { senderId } = (await admin("senders")).senders[0];
  const { bucketId } = (await admin("buckets")).buckets[0];
  const storage = { provider: "team", bucketId };
  const load = async (group: string) => (await admin(group + "?manage=1"))[group][0].access;
  for (const [group, id, service, config] of [
    ["senders", senderId, "email", { senderId }], ["buckets", bucketId, "storage", storage],
  ] as const) {
    await author(group + "?manage=1", "GET", undefined, 403);
    await author(group + "?app=separate", "GET", undefined, 404);
    await author(group + "?app=gallery&manage=1", "GET", undefined, 400);
    assert.deepEqual((await second.request(group))[group], []);
    assert.deepEqual((await author(group + "?app=other"))[group], []);
    const list = await author(group + "?app=gallery");
    assert.equal(list.projects, undefined);
    assert.equal(list[group].length, 1);
    assert.equal(list[group][0].access, undefined);
    await author("apps/other/" + service, "PUT", config, 404);
    const route = group + "/" + id + "/access";
    const original = await load(group);
    assert.deepEqual(original.allowed, [gallery.id]);
    assert.deepEqual(original.linked, []);
    const change = { revision: original.revision, allowed: null };
    await author(route, "PUT", change, 403);
    await author(path + service, "PUT", config);
    await admin(route, "PUT", change, 409);
    const { revision, linked } = await load(group);
    assert.deepEqual(linked, [gallery.id]);
    await admin(route, "PUT", { revision, allowed: [gallery, other] });
    await admin(route, "PUT", { revision, allowed: null }, 409);
    await author("apps/other/" + service, "PUT", config);
  }
  const runtime = (op: string, args: object) => author(path + "runtime", "POST", call(revisionId, op, args));
  await author(path + "email/test", "POST", {});
  assert.equal(sent, 1);
  const { id } = (await runtime("storage.upload", image)).data;
  assert.equal((await author(path + "guests")).ready, true);
  const restrict = async (group: string, id: string, selected: typeof allowed | null) =>
    admin(group + "/" + id + "/access", "PUT", { revision: (await load(group)).revision, allowed: selected });
  await restrict("senders", senderId, [other]);
  await restrict("buckets", bucketId, [other]);
  assert.equal((await author(path + "guests")).ready, false);
  assert.equal((await runtime("email.send", mail)).error.code, "SERVICE_DISABLED");
  assert.equal(sent, 1);
  assert.equal((await runtime("storage.get", { id })).ok, false);
  assert.equal(objects.size, 1);
  const intact = await author("apps/other/services");
  assert.equal(intact.email.enabled, true);
  assert.equal(intact.storage.enabled, true);
  await author("apps/other/email/test", "POST", {});
  assert.equal(sent, 2);
  await restrict("buckets", bucketId, []);
  assert.equal((await author("apps/other/services")).storage.enabled, false);
  assert.deepEqual((await author("buckets")).buckets, []);
  await restrict("buckets", bucketId, null);
  assert.equal((await author(path + "services")).storage.enabled, false);
  await author(path + "storage", "PUT", storage);
  assert.deepEqual((await runtime("storage.get", { id })).data.base64, image.base64);
  await restrict("buckets", bucketId, allowed);
  await restrict("senders", senderId, allowed);
  await author(path + "transfer", "POST", { userId: second.id });
  await second.request(path + "storage", "PUT", storage, 404);
  await second.request(path + "email", "PUT", { senderId }, 404);
  await admin("buckets/" + bucketId + "/access", "PUT",
    { revision: (await load("buckets")).revision, allowed }, 409);
  await restrict("senders", senderId, [other]);
  await author("apps/other", "DELETE", { confirm: "other" });
  await author("deploy", "POST", bundle("personal", "other"));
  await author("apps/other/email", "PUT", { senderId }, 404);
  assert.equal((await pool.query("select from milk.service_grants")).rowCount, 0);
});
