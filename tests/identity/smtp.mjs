// Run separately with node --import tsx --test tests/identity/smtp.mjs.
// The temporary CA is trusted only in this test process.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TLSSocket, createSecureContext, setDefaultCACertificates } from "node:tls";
import { delivery } from "../../apps/server/src/identity/delivery.ts";

test("the SMTP adapter submits a complete invitation over verified STARTTLS", { timeout: 15000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "milk-smtp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost",
    "-keyout", "key.pem", "-out", "cert.pem",
  ], { cwd: dir, stdio: "ignore" });
  const cert = readFileSync(join(dir, "cert.pem"), "utf8");
  setDefaultCACertificates([cert]);
  const secureContext = createSecureContext({ cert, key: readFileSync(join(dir, "key.pem")) });
  const commands = [];
  let message = "";
  const server = createServer(socket => {
    function respond(channel) {
      let pending = "";
      let data = false;
      function receive(chunk) {
        pending += chunk;
        while (pending.includes("\r\n")) {
          const end = pending.indexOf("\r\n");
          const line = pending.slice(0, end);
          pending = pending.slice(end + 2);
          if (data && line !== ".") {
            message += line + "\n";
            continue;
          }
          const command = line.split(" ")[0];
          commands.push(command);
          if (command === "STARTTLS") {
            channel.off("data", receive);
            channel.write("220 Ready\r\n");
            respond(new TLSSocket(channel, { secureContext, isServer: true }));
            return;
          }
          if (command === "EHLO") channel.write(channel.encrypted ? "250 local\r\n" : "250-local\r\n250 STARTTLS\r\n");
          else if (!channel.encrypted) channel.end("530 TLS required\r\n");
          else if (command === "DATA") { data = true; channel.write("354 Send data\r\n"); }
          else if (command === "QUIT") channel.end("221 Bye\r\n");
          else { data = false; channel.write("250 OK\r\n"); }
        }
      }
      channel.on("data", receive);
    }
    respond(socket);
    socket.write("220 localhost SMTP\r\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const send = delivery({
    MILK_EMAIL_FROM: "invitations@milk.example", MILK_SMTP_HOST: "127.0.0.1",
    MILK_SMTP_PORT: String(server.address().port),
  });
  await send({ id: "milk-invite-1", to: "team@milk.example", subject: "Invitation",
    text: "Rejoindre Milk", html: "<p>Rejoindre Milk</p>" });
  assert.deepEqual(commands.slice(0, 7), ["EHLO", "STARTTLS", "EHLO", "MAIL", "RCPT", "DATA", "."]);
  assert.match(message, /From: invitations@milk.example/);
  assert.match(message, /To: team@milk.example/);
  assert.match(message, /Message-ID: <milk-invite-1@milk.example>/i);
  assert.match(message, /<p>Rejoindre Milk<\/p>/);
});
