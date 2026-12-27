import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { z } from "zod";
import { routes, type Input, type Output, type Files, MAX_DEPLOY_BYTES } from "../../core/src/index.js";
import { fail, CliError } from "./errors.js";
import { inspect, jsonFile, localRoot, optional, save } from "./files.js";

export function originOf(value: string): string {
  const url = URL.parse(value);
  if (!url || !/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(value) ||
      (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
    fail("INVALID_ORIGIN", "Specify an HTTPS origin or loopback HTTP origin, without credentials or paths.");
  }
  return url.origin;
}

export function appUrl(value: string) {
  const parts = /^(https?:\/\/[^/]+)\/apps\/([a-z0-9-]+)\/?$/.exec(value);
  if (!parts) fail("INVALID_URL", "Expected the stable URL ending in /apps/<slug>.");
  return { origin: originOf(parts[1]), slug: parts[2] };
}

const home = process.env.XDG_CONFIG_HOME;
const config = join(home && isAbsolute(home) ? home : join(homedir(), ".config"), "milk");
let resolvedConfig: string | undefined;
const configFile = (name: string) => join(resolvedConfig ??= localRoot(config), name);
const credentials = (origin: string) => configFile(createHash("sha256").update(origin).digest("hex") + ".json");

export function defaultOrigin() {
  if (process.env.MILK_ORIGIN) return originOf(process.env.MILK_ORIGIN);
  const file = configFile("current.json");
  if (!optional(file)) fail("NO_ORIGIN", "Run milk login or set MILK_ORIGIN.");
  return originOf(z.string().parse(jsonFile(file)));
}

function tokenFor(origin: string) {
  const env = process.env.MILK_TOKEN;
  if (env) {
    if (!process.env.MILK_ORIGIN || originOf(process.env.MILK_ORIGIN) !== origin) {
      fail("ORIGIN_MISMATCH", "Set MILK_ORIGIN to the intended origin when using MILK_TOKEN.");
    }
    return env;
  }
  const file = credentials(origin);
  if (!optional(file)) fail("LOGIN_REQUIRED", "Run milk login for this origin.");
  if (inspect(file)!.mode & 0o077) fail("PERMISSIONS", "Restrict Milk credential permissions to 0600.");
  return z.strictObject({ origin: z.literal(origin), token: z.string() }).parse(jsonFile(file)).token;
}

async function readToken(piped: boolean): Promise<string> {
  const input = process.stdin;
  if (piped) {
    if (input.isTTY) fail("TOKEN_REQUIRED", "Pipe a token or omit --token-stdin for hidden input.");
    let value = "";
    for await (const chunk of input.setEncoding("utf8")) {
      value += chunk;
      if (value.length > 8192) fail("INVALID_TOKEN", "Token too long.");
    }
    return value.trim();
  }
  if (!input.isTTY) fail("TOKEN_REQUIRED", "Use --token-stdin for non-interactive login.");
  const output = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const rl = createInterface({ input, output, terminal: true, historySize: 0 });
  process.stderr.write("Milk CLI token (hidden): ");
  try {
    return await new Promise<string>((resolve) => {
      rl.once("SIGINT", () => resolve(""));
      rl.once("close", () => resolve(""));
      rl.question("", (answer) => resolve(answer.trim()));
    });
  } finally {
    rl.close();
    process.stderr.write("\n");
  }
}

export async function login(value: string, piped: boolean) {
  const origin = originOf(value);
  const token = await readToken(piped);
  const { user } = await request(origin, "me", {}, "", token);
  if (!user) fail("UNAUTHORIZED", "Token was not accepted.");
  save(credentials(origin), JSON.stringify({ origin, token }), true);
  save(configFile("current.json"), JSON.stringify(origin), true);
  return { origin, authenticated: true };
}

// The active device token is opaque. Check decoded file bytes too, even
// when a pasted token has no recognizable assignment or provider prefix.
function rejectToken(files: Files, token: string) {
  for (const [name, data] of Object.entries(files)) {
    if (name.includes(token) || Buffer.from(data, "base64").includes(token)) {
      fail("SECRET", "Remove the device credential from the project.");
    }
  }
}

type Endpoint = "detail" | "me" | "deploy" | "checkout" | "promote" | "rollback" |
  "context" | "apps" | "audience" | "setAudience" | "starter" | "members" | "transfer" | "deleteApp";
export async function request<K extends Endpoint>(
  origin: string, operation: K, input: Input<K>, id = "", token = tokenFor(origin),
): Promise<Output<K>> {
  if (!/^[!-~]{1,8192}$/.test(token)) fail("INVALID_TOKEN", "Supply a single CLI token.");
  if (id === "." || id === "..") fail("INVALID_ID", "Invalid revision.");
  if ("source" in input) {
    rejectToken(input.source, token);
    rejectToken(input.assets, token);
  }
  const route = routes[operation];
  const path = route.path.replace(/:(revisionId|slug)/, () => encodeURIComponent(id));
  const body = route.method === "GET" ? undefined : JSON.stringify(route.input.parse(input));
  if (body && Buffer.byteLength(body) > MAX_DEPLOY_BYTES) fail("LIMIT", "Request exceeds 44 MiB.");
  try {
    const response = await fetch(origin + path, {
      method: route.method, body, redirect: "error", signal: AbortSignal.timeout(60000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    });
    let size = 0;
    const chunks: Uint8Array[] = [];
    if (!response.body) fail("BAD_RESPONSE", "Empty response.");
    const reader = response.body.getReader();
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      size += chunk.length;
      if (size > MAX_DEPLOY_BYTES) fail("LIMIT", "Response too large.");
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString();
    const data = JSON.parse(text);
    if (!response.ok) {
      const code = data?.error?.code;
      const safe = typeof code === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(code) && !code.includes(token);
      const hint: Record<number, string> = {
        400: "Check project files and request parameters.",
        401: "Run milk login with a valid CLI token.",
        403: "Insufficient permissions.",
        404: "Resource not found or hidden.",
        409: code === "SLUG_TAKEN"
          ? "Choose another app slug in milk.yaml or check out your existing app."
          : "Check out the current live version before retrying.",
      };
      fail(safe ? code : "HTTP_ERROR", "HTTP " + response.status + ". " + (hint[response.status] ?? "Request failed."));
    }
    // z.httpUrl excludes loopback. For deployment results record() also
    // requires an exact match to our trusted origin and revision path.
    const schema = operation === "deploy" || operation === "starter" || operation === "promote" || operation === "rollback"
      ? routes.deploy.output.extend({ url: z.url({ protocol: /^https?$/ }) })
      : route.output;
    const result = schema.safeParse(data);
    if (!result.success || (operation !== "me" && JSON.stringify(data).includes(token))) {
      fail("BAD_RESPONSE", "Invalid server response.");
    }
    if ("source" in result.data) rejectToken(result.data.source, token);
    return result.data as Output<K>;
  } catch (error) {
    if (error instanceof CliError) throw error;
    fail("REQUEST_FAILED", "Check server origin, response and connectivity. Redirects are refused.");
  }
}
