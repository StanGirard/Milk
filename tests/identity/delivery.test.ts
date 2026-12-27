import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";
import { delivery } from "../../apps/server/src/identity/delivery.js";

const sender = { MILK_EMAIL_FROM: "invitations@milk.example" };
const smtp = { ...sender, MILK_SMTP_HOST: "smtp.milk.example" };
const api = { ...sender, RESEND_API_KEY: "synthetic" };

test("only complete, unambiguous mail configurations enable email", () => {
  for (const env of [
    {}, sender, { MILK_SMTP_HOST: "smtp.milk.example" }, { ...api, MILK_EMAIL_FROM: "invalid" },
    { ...api, MILK_EMAIL_ENDPOINT: "http://mail.example/send" },
    { ...api, MILK_EMAIL_ENDPOINT: "https://key@mail.example/send" },
    { ...api, MILK_EMAIL_ENDPOINT: "https://mail.example/send?key=synthetic" },
    { ...smtp, ...api }, { ...smtp, MILK_EMAIL_ENDPOINT: "https://mail.example/send" },
    { ...smtp, MILK_SMTP_USER: "sender" }, { ...smtp, MILK_SMTP_PASSWORD: "synthetic" },
    { ...smtp, MILK_SMTP_HOST: "smtp://mail.example" }, { ...smtp, MILK_SMTP_PORT: "0" },
    { ...smtp, MILK_SMTP_PORT: "65536" }, { ...smtp, MILK_SMTP_PORT: "25.5" },
  ]) assert.equal(delivery(env), undefined);
  for (const env of [api, smtp, { ...smtp, MILK_SMTP_PORT: "587", MILK_SMTP_USER: "sender",
    MILK_SMTP_PASSWORD: "synthetic" }]) assert.equal(typeof delivery(env), "function");
});

test("SMTP refuses a relay without TLS before authentication or message delivery", async t => {
  const commands: string[] = [];
  const server = createServer(socket => {
    socket.setEncoding("utf8");
    socket.write("220 milk.example SMTP\r\n");
    socket.on("data", chunk => {
      const command = String(chunk).split(" ")[0].trim();
      commands.push(command);
      if (command === "EHLO") socket.write("250-milk.example\r\n250 AUTH PLAIN\r\n");
      else socket.end("502 Command unavailable\r\n");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const send = delivery({
    ...sender, MILK_SMTP_HOST: "127.0.0.1", MILK_SMTP_PORT: String(address.port),
    MILK_SMTP_USER: "sender", MILK_SMTP_PASSWORD: "synthetic",
  });
  assert.ok(send);
  await assert.rejects(send({ id: "synthetic", to: "team@milk.example", subject: "Test", text: "Test", html: "Test" }));
  assert.deepEqual(commands, ["EHLO", "STARTTLS"]);
});
