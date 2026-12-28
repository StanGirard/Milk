import { z } from "zod";
import type { Output, SendEmail } from "../../../../packages/core/src/index.js";
import { problem, ServiceError } from "./common.js";

export interface ResendProvider {
  domains(key: string): Promise<Output<"mailDomains">>;
  send(key: string, id: string, from: string, email: Pick<SendEmail, "to" | "subject" | "text">): Promise<void>;
}

const pageSchema = z.object({
  has_more: z.boolean().optional(),
  data: z.array(z.object({
    id: z.string().min(1).max(128), name: z.string().min(1).max(253),
    status: z.string(), capabilities: z.object({ sending: z.string() }).optional(),
  })).max(100),
});

// App keys only ever go to Resend, independently of the portal mail relay.
export function resend(request: typeof fetch = fetch): ResendProvider {
  async function sendRequest(path: string, key: string, message?: { id: string; body: object }) {
    try {
      return await request("https://api.resend.com/" + path, {
        method: message ? "POST" : "GET", signal: AbortSignal.timeout(6500), redirect: "error",
        headers: {
          Authorization: "Bearer " + key, "Content-Type": "application/json",
          ...(message && { "Idempotency-Key": "milk/" + message.id }),
        },
        ...(message && { body: JSON.stringify(message.body) }),
      });
    } catch {
      problem(502, "RESEND_UNAVAILABLE");
    }
  }

  function refused(status: number): never {
    if (status === 401 || status === 403) problem(400, "RESEND_KEY");
    if (status === 429) problem(429, "RESEND_LIMIT");
    if (status === 422) problem(400, "RESEND_SENDER");
    problem(502, "RESEND_UNAVAILABLE");
  }

  return {
    async domains(key) {
      const domains: Output<"mailDomains">["domains"] = [];
      let after = "";
      for (let i = 0; i < 10; i++) {
        const response = await sendRequest("domains?limit=100" + after, key);
        const body = await response.json().catch(() => undefined);
        if (!response.ok) {
          if ((response.status === 401 || response.status === 403) &&
              z.object({ name: z.literal("restricted_api_key") }).safeParse(body).success) {
            return { restricted: true, domains: [] };
          }
          refused(response.status);
        }
        const parsed = pageSchema.safeParse(body);
        if (!parsed.success) problem(502, "RESEND_UNAVAILABLE");
        for (const { name, status, capabilities } of parsed.data.data) {
          domains.push({ name: name.toLowerCase(), verified: status === "verified" && (!capabilities || capabilities.sending === "enabled") });
        }
        const last = parsed.data.data.at(-1);
        if (!parsed.data.has_more || !last) return { restricted: false, domains };
        after = "&after=" + encodeURIComponent(last.id);
      }
      throw new ServiceError(400, "RESEND_TOO_MANY_DOMAINS");
    },
    async send(key, id, from, { to, subject, text }) {
      const response = await sendRequest("emails", key, { id, body: { from, to: [to], subject, text } });
      if (!response.ok) {
        await response.body?.cancel();
        refused(response.status);
      }
      const result = await response.json().catch(() => undefined);
      if (!z.object({ id: z.string().min(1) }).safeParse(result).success) problem(502, "RESEND_UNAVAILABLE");
    },
  };
}
