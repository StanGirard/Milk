import { z } from "zod";
import { SlackMessageSchema, type ApiCall, type HttpIntegration } from "../../../../packages/core/src/index.js";
import { problem, type ServiceContext } from "../services/common.js";

const bot = /^xoxb-[A-Za-z0-9-]{8,}$/;
const auth = z.object({ ok: z.literal(true), bot_id: z.string().min(1), team_id: z.string().min(1) });
const receipt = z.object({ ok: z.literal(true), channel: z.string(), ts: z.string().regex(/^\d+\.\d+$/) });
const failure = z.object({ ok: z.literal(false), error: z.string() });

async function post(ctx: ServiceContext, name: "auth.test" | "chat.postMessage", key: string, input: ApiCall["input"]) {
  const definition: HttpIntegration = { kind: "http", origin: "https://slack.com", auth: "bearer", actions: [] };
  const result = await ctx.externalApi(definition, {
    name: "slack", title: "Slack", path: "/api/" + name, method: "POST", fields: Object.keys(input),
  }, key, input);
  // Slack can return a logical failure in a successful HTTP response.
  const failed = failure.safeParse(result);
  if (failed.success) {
    const code = failed.data.error;
    if (["not_in_channel", "channel_not_found", "is_archived"].includes(code)) problem(403, "SLACK_CHANNEL");
    if (code === "missing_scope") problem(403, "SLACK_SCOPE");
    if (code === "ratelimited") problem(429, "API_RATE_LIMIT");
    if (["invalid_auth", "account_inactive", "token_revoked", "token_expired"].includes(code)) problem(403, "SLACK_TOKEN");
    problem(502, "API_UPSTREAM");
  }
  return result;
}

export async function verifySlack(ctx: ServiceContext, key: string) {
  if (!bot.test(key)) problem(400, "SLACK_TOKEN");
  const result = await post(ctx, "auth.test", key, {});
  const account = auth.safeParse(result);
  if (!account.success) problem(403, "SLACK_TOKEN");
  return account.data.team_id;
}

export function message(input: ApiCall["input"]) {
  const result = SlackMessageSchema.safeParse(input);
  if (!result.success) problem(400, "API_INPUT");
  return result.data.text;
}

export async function notifySlack(ctx: ServiceContext, key: string, channel: string, text: string) {
  const result = await post(ctx, "chat.postMessage", key, {
    channel, text, mrkdwn: false, unfurl_links: false, unfurl_media: false, parse: "none",
  });
  const reply = receipt.safeParse(result);
  if (!reply.success || reply.data.channel !== channel) problem(502, "API_FORMAT");
  // Return a receipt only. Never return the bot identity or channel details.
  return { sent: true, ts: reply.data.ts };
}
