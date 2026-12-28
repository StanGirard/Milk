// node --import tsx --test tests/tenant-runtime/s3.integration.mjs
// Starts a throwaway MinIO with synthetic keys on a random loopback port.
// Set MILK_TEST_MINIO_IMAGE to a locally available MinIO image identifier.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import aws4 from "aws4";
import { Client } from "undici";
import { s3 } from "../../apps/server/src/services/s3.ts";

test("S3 adapter signs binary uploads, reads and deletes for an independent object server", { timeout: 45000 }, async t => {
  const keys = { accessKeyId: randomBytes(10).toString("hex"), secretAccessKey: randomBytes(24).toString("hex") };
  const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", env: {
    ...process.env, MINIO_ROOT_USER: keys.accessKeyId, MINIO_ROOT_PASSWORD: keys.secretAccessKey,
  } }).trim();
  const id = docker("run", "--rm", "-d", "-p", "127.0.0.1::9000", "-e", "MINIO_ROOT_USER", "-e", "MINIO_ROOT_PASSWORD",
    process.env.MILK_TEST_MINIO_IMAGE || "quay.io/minio/minio:latest", "server", "/data");
  t.after(() => docker("rm", "-f", id));
  const local = "http://" + docker("port", id, "9000/tcp");
  for (let n = 0; n < 60; n++) {
    if (await fetch(local + "/minio/health/ready").then(r => r.ok, () => false)) break;
    await setTimeout(200);
  }
  const settings = { provider: "s3", endpoint: "https://objects.example", bucket: "photos", region: "us-east-1" };
  const connect = () => new Client(local);
  const admin = connect();
  const create = aws4.sign({ service: "s3", host: "objects.example", region: settings.region,
    path: "/photos", method: "PUT" }, keys);
  const result = await admin.request({ path: create.path, method: "PUT", headers: create.headers });
  await result.body.dump();
  await admin.close();
  assert.equal(result.statusCode, 200);
  const store = s3(connect);
  const args = [settings, keys, randomUUID(), randomUUID()];
  const content = randomBytes(512 * 1024 + 19);
  await store(...args, "PUT", content);
  assert.deepEqual(await store(...args, "GET"), content);
  await store(...args, "DELETE");
  await assert.rejects(store(...args, "GET"), { code: "OBJECT_MISSING" });
});
