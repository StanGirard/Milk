import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { z } from "zod";
import { routes, type Input, type Output, type Files, type SchedulePolicy, MAX_DEPLOY_BYTES } from "../../core/src/index.js";
import { fail, CliError } from "./errors.js";
import { inspect, jsonFile, localRoot, optional, save } from "./files.js";

export function originOf(value: string): string {
  const url = URL.parse(value);
  if (!url || !/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(value) ||
      (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
    const loopback = url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    fail("INVALID_ORIGIN", "Expected the address of a Milk server, " + (url && url.hostname && (url.protocol === "https:" || loopback)
      ? "without a path, query or credentials: " + url.origin
      : "such as https://milk.example.org. Plain HTTP is only accepted on localhost."));
  }
  return url.origin;
}

export function appUrl(value: string) {
  const parts = /^(https?:\/\/[^/]+)\/apps\/([a-z0-9-]+)(?:\/preview\/([A-Za-z0-9_-]{1,128}))?\/?$/.exec(value);
  if (!parts) {
    // Offer a known-safe URL without reflecting arbitrary query strings.
    const near = /^(https?:\/\/[^/?#@\s]+)\/(?:apps|studio)\/([a-z0-9-]+)(?:[/?#]|$)/.exec(value);
    fail("INVALID_URL", "Expected the app's stable address, " +
      (near ? near[1] + "/apps/" + near[2] : "https://milk.example.org/apps/<slug>, or its slug. List them with milk apps --json") + ".");
  }
  return { origin: originOf(parts[1]), slug: parts[2], previewId: parts[3] };
}

// A Studio link may name the live release or a draft. Keep that distinction
// until detail confirms the revision. Do not accept arbitrary query strings.
export function reviewUrl(value: string) {
  const parts = /^(https?:\/\/[^/?#@\s\\]+)\/studio\/([a-z0-9-]+)(?:\?revision=([\w-]{1,128}))?(?:#(?:taches|acces|api))?$/.exec(value)
    ?? /^(https?:\/\/[^/?#@\s\\]+)\/studio\/([a-z0-9-]+)\?job=[a-z][a-z0-9_]{0,62}#taches$/.exec(value);
  if (parts) return { origin: originOf(parts[1]), slug: parts[2], revisionId: parts[3] };
}

const home = process.env.XDG_CONFIG_HOME;
const config = join(home && isAbsolute(home) ? home : join(homedir(), ".config"), "milk");
let resolvedConfig: string | undefined;
const configFile = (name: string) => join(resolvedConfig ??= localRoot(config), name);
const credentials = (origin: string) => configFile(createHash("sha256").update(origin).digest("hex") + ".json");

export function defaultOrigin() {
  if (process.env.MILK_ORIGIN) return originOf(process.env.MILK_ORIGIN);
  const file = configFile("current.json");
  if (!optional(file)) fail("NO_ORIGIN", "No Milk server selected. Run milk login https://milk.example.org with your server's address, or set MILK_ORIGIN. milk dev needs neither.");
  return originOf(z.string().parse(jsonFile(file)));
}

// A person creates and pastes the token. An agent only relays the command.
const signIn = (origin: string) => "Create a token at " + origin + "/tokens, then run milk login " + origin +
  " in a terminal and paste it at the hidden prompt.";

function tokenFor(origin: string) {
  const env = process.env.MILK_TOKEN;
  if (env) {
    if (!process.env.MILK_ORIGIN || originOf(process.env.MILK_ORIGIN) !== origin) {
      fail("ORIGIN_MISMATCH", "Set MILK_ORIGIN to the intended origin when using MILK_TOKEN.");
    }
    return env;
  }
  const file = credentials(origin);
  if (!optional(file)) fail("LOGIN_REQUIRED", "No token stored for " + origin + ". " + signIn(origin));
  // Windows has no POSIX modes. The user profile protects the file there.
  if (process.platform !== "win32" && inspect(file)!.mode & 0o077) fail("PERMISSIONS", "Other users can read your token. Run chmod 600 " + JSON.stringify(file) + ".");
  return z.strictObject({ origin: z.literal(origin), token: z.string() }).parse(jsonFile(file)).token;
}

export async function readCredential(piped: boolean, keyFor?: string): Promise<string> {
  const input = process.stdin;
  if (piped) {
    if (keyFor && input.isTTY) fail("KEY_REQUIRED", "Pipe a provider key or omit --key-stdin for hidden input.");
    if (input.isTTY) fail("TOKEN_REQUIRED", "Pipe a token or omit --token-stdin for hidden input.");
    let value = "";
    for await (const chunk of input.setEncoding("utf8")) {
      value += chunk;
      if (keyFor && value.length > 4098) fail("API_KEY", "Provider key exceeds 4096 characters.");
      if (value.length > 8192) fail("INVALID_TOKEN", "Token too long.");
    }
    return keyFor ? value.replace(/\r?\n$/, "") : value.trim();
  }
  if (keyFor && !input.isTTY) fail("KEY_REQUIRED", "Use an interactive terminal or pipe a provider key with --key-stdin.");
  if (!input.isTTY) fail("TOKEN_REQUIRED", "The hidden prompt needs an interactive terminal. Ask the person to run this command themselves, or pipe the token with --token-stdin. Never paste it in a conversation.");
  const output = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const rl = createInterface({ input, output, terminal: true, historySize: 0 });
  process.stderr.write(keyFor ? "Provider key for " + keyFor + " (hidden): " : "Milk CLI token (hidden): ");
  try {
    return await new Promise<string>((resolve) => {
      rl.once("SIGINT", () => resolve(""));
      rl.once("close", () => resolve(""));
      rl.question("", (answer) => resolve(keyFor ? answer : answer.trim()));
    });
  } finally {
    rl.close();
    process.stderr.write("\n");
  }
}

export async function login(value: string, piped: boolean) {
  const origin = originOf(value);
  const token = await readCredential(piped);
  const { user } = await request(origin, "me", {}, "", token);
  if (!user) fail("UNAUTHORIZED", "The token was not accepted. " + signIn(origin));
  save(credentials(origin), JSON.stringify({ origin, token }), true);
  save(configFile("current.json"), JSON.stringify(origin), true);
  return { origin, authenticated: true, email: user.email };
}

// The active device token is opaque. Check decoded file bytes too, even
// when a pasted token has no recognizable assignment or provider prefix.
function rejectToken(files: Files, token: string) {
  for (const [name, data] of Object.entries(files)) {
    if (name.includes(token) || Buffer.from(data, "base64").includes(token)) {
      fail("SECRET", "Your Milk token appears in " + (name.includes(token) ? "a file name" : name) + ". Remove it, then revoke it in the portal if the file was shared.");
    }
  }
}

function reason(error: unknown) {
  const { name, cause } = error as { name?: string; cause?: { code?: unknown; message?: unknown } };
  if (name === "TimeoutError") return "no answer within 60 seconds";
  if (/redirect/i.test(String(cause?.message))) return "the server redirects to another address, use that final address";
  const code = String(cause?.code ?? "");
  const known: Record<string, string> = {
    ECONNREFUSED: "connection refused, check that the server is running and the port is right",
    ENOTFOUND: "unknown host name", EAI_AGAIN: "the host name cannot be resolved, check the network",
    ECONNRESET: "connection interrupted", UND_ERR_SOCKET: "connection interrupted",
  };
  return known[code] ?? (/^[A-Z][A-Z0-9_]{2,63}$/.test(code) ? code : "network error");
}

function advice(origin: string, operation: Endpoint, status: number, code: unknown) {
  if (operation === "resolveAppLink" && (status === 400 || status === 404)) {
    return "Check the live domain and the selected organization. You can also run milk share <slug> on the current server.";
  }
  if (operation === "newIntegration" || operation === "connectionTarget") {
    if (code === "API_NAME_TAKEN") return "Choose an unused action name. Check milk integrations --json and the app's Connections tab.";
    if (code === "API_LIMIT") return "This scope already has 24 connections.";
    if (code === "CONFIG_CHANGED") return "The selected apps or their owners changed. Check the selection before retrying.";
    if (code === "API_ACCESS") return "The provider refused this key. Check its permissions and authentication scheme.";
    if (code === "API_SENSITIVE_SETTING") return "Keep credentials out of the label, endpoint and definition. Supply the provider key separately.";
    if (status === 403) return "Use an app owner token for --app or an organization admin token for --org on a server supporting CLI creation.";
    if (status === 400) return "Check the connection definition, target and key format. Run milk connections create --help.";
  }
  switch (code) {
    case "APP_NOT_CONNECTED":
    case "APP_CONTRACT_CHANGED": return "Run milk exchanges --json in this project. Ask the source owner for access in Studio → Échanges, then update services.imports with the approved definition and publish a new draft.";
    case "INVALID_EXPORT": return "Run milk check --json and compare services.exports with the database schema. Use a shared table and declared scalar columns.";
    case "APP_FIXTURE_INVALID":
    case "APP_FIXTURE_MISSING": return "Add a synthetic response per alias to $apps in milk/fixtures.json. Metrics use {value: 42}, commands use {id: 'demo'}.";
    case "API_NOT_CONNECTED": return "Run milk deploy --draft --json to keep a preview. Compare services.api with milk status --json and ask an admin to approve the app in " + origin + "/connections#api. The app owner can also connect an app-specific key in Studio.";
    case "CHECKS_FAILED": return "This revision contains blocking issues. See milk status --json or Studio for file names, lines and fixes.";
    case "SLUG_TAKEN": return "Choose another app address in milk.yaml, or check out your existing app.";
    case "INCOMPATIBLE_SCHEMA": return "Published tables and columns can be added, never removed, renamed, retyped or moved between personal and team.";
    case "INVALID_ARCHIVE": case "INVALID_DATA":
      return "The server refused " + (code === "INVALID_DATA" ? "the tables or seed" : "a file name or its contents") +
        ". Run milk deploy --dry-run --json. If it reports nothing, update the CLI: npm install -g " + origin + "/downloads/milk-cli.tgz.";
  }
  if (status === 401) return "Token refused by " + origin + ". It may have expired after 30 days, been revoked, or been cancelled by a password change. " + signIn(origin);
  if (status === 403) {
    return ["promote", "rollback", "audience", "setAudience", "transfer", "deleteApp"].includes(operation)
      ? "Only the owner of the app can do this." + (operation === "promote" ? " Send them the preview address." : "")
      : "Your account is not an editor of this app. Ask its owner to change your role in Studio → Accès.";
  }
  if (status === 404 && operation === "checkoutDraft") return "Draft not found or no longer current. Check the preview URL and your organization. Run milk status <slug> --json to choose a current proposal.";
  if (status === 404) return "This account sees no such app or revision. Check milk apps --json and the organization in milk whoami --json.";
  if (status === 409) return "Check out the current live version before retrying.";
  if (status === 413) return "The request is too large for this server.";
  if (status === 429) return "Too many attempts. Wait a few minutes before retrying.";
  if (status >= 500) return "The server failed. Check " + origin + "/healthz and milk status --json before retrying.";
  return "Check project files and request parameters.";
}

type Endpoint = "runtime" | "newIntegration" | "connectionTarget" | "resolveAppLink" |
  "detail" | "me" | "deploy" | "checkout" | "checkoutDraft" | "promote" | "rollback" | "schema" | "schemaPlan" |
  "context" | "apps" | "audience" | "setAudience" | "starter" | "members" | "transfer" | "deleteApp" | "problems" | "checks" | "review" | "services" | "jobs" | "jobTests" | "toggleJob" | "monitorJob" | "testJob" | "integrations" | "appConfig" | "exchanges";
export async function request<K extends Endpoint>(
  origin: string, operation: K, input: Input<K>, id: string | { slug: string; revisionId: string; job?: string } = "", token = tokenFor(origin),
  { intent, liveVersion, schedules }: {
    intent?: "test" | "enable" | "enable-post" | "disable" | "track" | "untrack"; liveVersion?: number; schedules?: SchedulePolicy;
  } = {},
): Promise<Output<K>> {
  if (!/^[!-~]{1,8192}$/.test(token)) fail("INVALID_TOKEN", "Expected one token without spaces or line breaks. " + signIn(origin));
  if ("source" in input) {
    rejectToken(input.source, token);
    rejectToken(input.assets, token);
  }
  const route = routes[operation];
  const path = route.path.replace(/:(revisionId|slug|job)/g, (_, field: "revisionId" | "slug" | "job") => {
    const value = typeof id === "string" ? id : id[field];
    if (!value || value === "." || value === "..") fail("INVALID_ID", "Invalid app or revision.");
    return encodeURIComponent(value);
  });
  const body = route.method === "GET" ? undefined : JSON.stringify(route.input.parse(input));
  if (operation === "newIntegration" && body?.includes(token)) {
    fail("API_SENSITIVE_SETTING", "Keep the Milk device token separate from the provider key.");
  }
  if (body && Buffer.byteLength(body) > MAX_DEPLOY_BYTES) fail("LIMIT", "Request exceeds 44 MiB.");
  try {
    const response = await fetch(origin + path, {
      method: route.method, body, redirect: "error", signal: AbortSignal.timeout(60000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "X-Milk-Drafts": "1", "X-Milk-Visibility": "2",
        ...(intent && { "X-Milk-Job-Intent": intent }),
        ...(schedules && { "X-Milk-Schedules": schedules }),
        ...(operation === "runtime" && liveVersion !== undefined && {
          "X-Milk-Version": String(liveVersion), "X-Milk-Environment": "production",
        }),
        ...(["integrations", "appConfig"].includes(operation) && { "X-Milk-Mcp-Tools": "1" }),
        ...(operation === "jobs" && { "X-Milk-Job-Health": "1" }),
        ...(["jobs", "jobTests", "testJob"].includes(operation) && { "X-Milk-Job-Diagnostics": "1" }) },
    });
    let size = 0;
    const chunks: Uint8Array[] = [];
    if (!response.body) fail("BAD_RESPONSE", "Empty response from " + origin + ".");
    const reader = response.body.getReader();
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      size += chunk.length;
      if (size > MAX_DEPLOY_BYTES) fail("LIMIT", "Response too large.");
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      fail("REQUEST_FAILED", origin + " answered HTTP " + response.status + " without JSON. Check that this address is a Milk server: " + origin + "/healthz.");
    }
    if (!response.ok) {
      const code = data?.error?.code;
      const safe = typeof code === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(code) && !code.includes(token)
        && !("key" in input && typeof input.key === "string" && code.toLowerCase().includes(input.key.toLowerCase()));
      fail(safe ? code.toUpperCase() : "HTTP_ERROR", "HTTP " + response.status + ". " + advice(origin, operation, response.status, code));
    }
    // z.httpUrl excludes loopback. For deployment results record() also
    // requires an exact match to our trusted origin and revision path.
    const schema = operation === "deploy" || operation === "starter" || operation === "promote" || operation === "rollback"
      ? routes.deploy.output.extend({ url: z.url({ protocol: /^https?$/ }) })
      : route.output;
    const result = schema.safeParse(data);
    if (!result.success || (operation !== "me" && JSON.stringify(data).includes(token))) {
      fail("BAD_RESPONSE", "Unexpected response. The server may be newer than this CLI: npm install -g " + origin + "/downloads/milk-cli.tgz.");
    }
    if ("source" in result.data) rejectToken(result.data.source, token);
    return result.data as Output<K>;
  } catch (error) {
    if (error instanceof CliError) throw error;
    fail("REQUEST_FAILED", "Cannot reach " + origin + ": " + reason(error) + "." +
      (route.method === "GET" || operation === "resolveAppLink" ? "" : " The change may still have been applied. Check milk status --json before retrying."));
  }
}
