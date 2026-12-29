import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { MockAgent, MockClient } from "undici";
import { createAwsBucket } from "../../apps/server/src/services/s3.js";
import { awsEndpoint } from "../../packages/core/src/index.js";
import { fixture, project, random } from "./fixture.js";

const newName = () => "milk-" + randomUUID();
const pair = () => ({ accessKeyId: random(), secretAccessKey: random() });

test("AWS creation is regional, signed, private and never repeats a create against an existing bucket", async t => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(() => agent.close());
  const keys = pair();
  const bucket = newName();
  const path = "/" + bucket;
  for (const region of ["eu-west-3", "us-east-1"]) {
    for (const [head, put, code] of [
      [200, 0, "S3_EXISTS"], [403, 0, "S3_CREATE_DENIED"], [301, 0, "S3_EXISTS"],
      [404, 409, "S3_EXISTS"], [404, 503, "S3_CREATE_UNKNOWN"], [404, 200, null],
    ] as const) {
      let puts = 0;
      const create = createAwsBucket(url => {
        assert.equal(url.origin, awsEndpoint(region));
        const client = new MockClient(url.origin, { agent });
        const headers = { authorization: /^AWS4-HMAC-SHA256 / };
        client.intercept({ method: "HEAD", path, headers }).reply(head, "");
        client.intercept({ method: "PUT", path, headers }).reply(input => {
          puts++;
          const body = String(input.body ?? "");
          if (region === "us-east-1") assert.equal(body, "");
          else assert.match(body, /<LocationConstraint>eu-west-3<\/LocationConstraint>/);
          assert.ok(!JSON.stringify(input.headers).toLowerCase().includes("x-amz-acl"));
          return { statusCode: put, data: "" };
        });
        return client;
      });
      const task = create({ provider: "s3", endpoint: "https://ignored.example", bucket, region }, keys);
      if (code) await assert.rejects(task, { code });
      else await task;
      assert.equal(puts, head === 404 ? 1 : 0);
    }
  }
});

test("AWS creation requires explicit confirmation, a generated name and authority over the key and scope", async t => {
  const created: string[] = [];
  const keys = pair();
  const { owner, invite, pool } = await fixture(t, { createBucket: async (settings, pair) => {
    assert.equal(settings.endpoint, awsEndpoint("eu-west-3"));
    assert.ok(pair.secretAccessKey === keys.secretAccessKey);
    created.push(settings.bucket);
  } });
  const builder = await invite("builder");
  await builder.request("deploy", "POST", project("photos"));
  const path = "buckets/aws";
  const request = { ...keys, bucket: newName(), confirm: true, region: "eu-west-3" };
  await owner.request(path, "POST", { ...request, confirm: false }, 400);
  await owner.request(path, "POST", { ...request, bucket: "existing" }, 400);
  await owner.request(path, "POST", { ...request, region: "eu-west-3.example" }, 400);
  await owner.request(path, "POST", { ...request, endpoint: "https://elsewhere.example" }, 400);
  await owner.request(path, "POST", { ...request, app: "photos" }, 404);
  await builder.request(path, "POST", request, 403);
  assert.equal(created.length, 0);
  await owner.request(path, "POST", request);
  const { secret } = await builder.request("secrets", "POST", { app: "photos", name: "MEDIA", value: keys, returnRef: true });
  const scoped = { bucket: newName(), confirm: true, region: "eu-west-3", secret };
  await owner.request(path, "POST", scoped, 404);
  await builder.request(path, "POST", { ...scoped, app: "photos" });
  assert.deepEqual(created, [request.bucket, scoped.bucket]);
  const { rows } = await pool.query("select details from milk.audit where action='bucket.provision.request'");
  assert.equal(rows.length, 2);
  assert.ok(!JSON.stringify(rows).includes(keys.secretAccessKey));
  assert.equal((await owner.request("buckets")).buckets.length, 0);
  assert.equal((await builder.request("resources")).secrets[0].destination, "s3:" + awsEndpoint("eu-west-3"));
  await builder.request(path, "POST", { ...scoped, region: "us-west-2", app: "photos" }, 409);
  assert.equal(created.length, 2);
});
