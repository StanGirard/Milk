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
  const send = (args = mail) => admin(path + "runtime", "POST", call(revisionId, "email.send", args));
  assert.equal((await send()).error.code, "SERVICE_DISABLED");
  await editor.request(path + "email", "PUT", { ...sender, key }, 403);
  await admin(path + "email", "PUT", { ...sender, key, from: "x@other.example" }, 400);
  assert.equal((await admin(path + "email/domains", "POST", { key })).domains.length, 2);
  await admin(path + "email", "PUT", { ...sender, key });
  await admin(path + "email", "PUT", sender);
  assert.deepEqual((await admin(path + "services")).email.settings, sender);
  assert.equal((await editor.request(path + "services")).email.settings, undefined);
  const saved = (await pool.query("select * from milk.app_services")).rows;
  assert.ok(saved[0].ciphertext);
  assert.ok(!JSON.stringify(saved).includes(key));
  const options = { ...mail, to: "outside@demo.example" };
  assert.equal((await send(options)).error.code, "RECIPIENT_DENIED");
  const draft = await admin("deploy", "POST", { ...bundle(), version: 1, mode: "draft" });
  const simulated = await admin(path + "runtime", "POST", call(draft.revisionId, "email.send", mail));
  assert.equal(simulated.data.simulated, true);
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
  const file = (await runtime("upload", image, draft.revisionId)).data;
  assert.equal(bucket.size, 1);
  assert.deepEqual((await runtime("list", {}, draft.revisionId, viewer.request)).data, [file]);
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
  const denied = (name: string) => resend(async () => Response.json({ name }, { status: 401 }));
  assert.deepEqual(await denied("restricted_api_key").domains(key), { domains: [], restricted: true });
  await assert.rejects(denied("invalid_api_key").domains(key), { code: "RESEND_KEY" });
});
