// Called by test-recovery against its isolated, restored database.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const host = "127.0.0.1";
const socket = createServer().listen(0, host);
await once(socket, "listening");
const { port } = socket.address();
socket.close();
await once(socket, "close");

const secret = randomBytes(32).toString("hex");
const child = spawn(process.env.POSTGREST_BIN || "postgrest", [], {
  env: {
    PATH: process.env.PATH,
    PGRST_DB_URI: `postgresql://milk_authenticator@${host}:${process.env.PGPORT}/recovered`,
    PGRST_DB_SCHEMAS: "app_a",
    PGRST_JWT_SECRET: secret,
    PGRST_SERVER_HOST: host,
    PGRST_SERVER_PORT: String(port),
    PGRST_LOG_LEVEL: "error",
  },
  stdio: "ignore",
});
await once(child, "spawn");
const stopped = once(child, "exit");
const url = `http://${host}:${port}/notes?select=label`;

function token(role) {
  const data = [{ alg: "HS256" }, { role, exp: Math.floor(Date.now() / 1000) + 30 }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  return `${data}.${createHmac("sha256", secret).update(data).digest("base64url")}`;
}

try {
  let status;
  for (let i = 0; i < 100 && child.exitCode === null; i++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(1000) }).catch(() => null);
    status = response?.status;
    if (status === 401) break;
    await delay(50);
  }
  assert.equal(status, 401);
  const request = (role) => fetch(url, {
    headers: { Authorization: `Bearer ${token(role)}` },
    signal: AbortSignal.timeout(3000),
  });
  assert.equal((await request("milk_test_b")).status, 403);
  const allowed = await request("milk_test_a");
  assert.equal(allowed.status, 200);
  assert.deepEqual(await allowed.json(), [{ label: "synthetic" }]);
  console.log("Loopback PostgREST after restore passed (401, 403, 200).");
} finally {
  child.kill();
  await stopped;
}
