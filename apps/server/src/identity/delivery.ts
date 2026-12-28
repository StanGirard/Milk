import { createTransport } from "nodemailer";
import { z } from "zod";

type Message = {
  id: string;
  to: string;
  subject: string;
  text: string;
  html: string;
};

// Name what failed for the operator, never the recipient or the settings.
export function mailFailure(error: unknown) {
  const { code, responseCode, status } = error as { code?: unknown; responseCode?: unknown; status?: unknown };
  const answer = [responseCode, status].find(value => Number.isInteger(value));
  const reason = typeof code === "string" && /^[A-Z][A-Z_]{1,40}$/.test(code) ? code : answer ? "" : "no answer";
  console.error("E-mail not sent: " + [reason, answer && "HTTP or SMTP " + answer].filter(Boolean).join(", "));
}

// An incomplete configuration must never silently select a different relay.
// Only server-owned templates can call this function. Apps have no general
// purpose relay here. Each app has its own separately configured Resend sender.
export function delivery(env: NodeJS.ProcessEnv) {
  const from = z.email().max(254).safeParse(env.MILK_EMAIL_FROM?.trim()).data;
  if (!from) return;
  const host = env.MILK_SMTP_HOST?.trim();
  const user = env.MILK_SMTP_USER?.trim();
  const pass = env.MILK_SMTP_PASSWORD;
  const key = env.RESEND_API_KEY?.trim();
  if (host || user || pass || env.MILK_SMTP_PORT) {
    const port = Number(env.MILK_SMTP_PORT || 465);
    if (key || env.MILK_EMAIL_ENDPOINT?.trim() || !host || !/^[a-z0-9][a-z0-9.-]*$/i.test(host) ||
        !Number.isInteger(port) || port < 1 || port > 65535 || Boolean(user) !== Boolean(pass)) return;
    return async ({ to, subject, text, html, id }: Message) => {
      const mailer = createTransport({
        host, port, secure: port === 465, requireTLS: true,
        tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
        auth: user && pass ? { user, pass } : undefined,
        connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 8000, dnsTimeout: 5000,
        disableFileAccess: true, disableUrlAccess: true, logger: false, debug: false,
      });
      await mailer.sendMail({ from, to, subject, text, html, messageId: "<" + id + "@" + from.split("@")[1] + ">" });
    };
  }
  const endpoint = URL.parse(env.MILK_EMAIL_ENDPOINT?.trim() || "https://api.resend.com/emails");
  if (!key || /[\r\n]/.test(key) || endpoint?.protocol !== "https:" ||
      endpoint.username || endpoint.password || endpoint.hash || endpoint.search) return;
  return async ({ to, subject, text, html, id }: Message) => {
    const response = await fetch(endpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: "Bearer " + key, "Content-Type": "application/json", "Idempotency-Key": id,
      },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
    });
    await response.body?.cancel();
    if (!response.ok) throw Object.assign(new Error("Mail provider unavailable"), { status: response.status });
  };
}
