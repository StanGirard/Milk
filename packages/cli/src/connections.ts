import {
  ApiKeySchema, IntegrationSchema, mcpFields, NewIntegrationSchema, SlugSchema, type Integration, type Output,
} from "../../core/src/index.js";
import { hasArchiveCredential } from "../../core/src/credential.js";
import { defaultOrigin, readCredential, request } from "./api.js";
import { fail } from "./errors.js";
import { jsonFile } from "./files.js";

type Options = {
  app?: string; org?: boolean; grant?: string[]; keyStdin?: boolean;
  label?: string; definition?: string; url?: string; method?: string; auth?: string;
  fields?: string; dynamic?: boolean; execution?: string; accept?: string; tool?: string;
};

function configure(name: string | undefined, options: Options): Integration {
  const { url, method, auth, fields, dynamic, execution, accept, definition, tool } = options;
  let value: unknown;
  if (definition !== undefined) {
    if ([name, url, method, auth, fields, dynamic, execution, accept, tool].some(option => option !== undefined)) {
      fail("USAGE", "Use --definition with a complete definition instead of HTTP action options.");
    }
    value = jsonFile(definition);
  } else {
    if (!name || !url) fail("USAGE", "Supply the action name and --url https://api.example.org/path or use --definition <file>.");
    const target = URL.parse(url);
    // Reject ambiguous paths, normalized parent segments, user info and
    // query strings. The request input supplies any query parameters.
    if (!target || target.protocol !== "https:" || target.port ||
        (url !== target.origin && url !== target.origin + target.pathname)) {
      fail("INVALID_URL", "Use an HTTPS provider URL with a fixed path and no credentials, port, query or fragment.");
    }
    if (dynamic && (fields !== undefined || target.pathname !== "/")) {
      fail("USAGE", "Use --dynamic with an HTTPS origin only. Set the relative path and input fields at call time.");
    }
    const mcp = accept === "mcp";
    if (mcp && (!tool || dynamic || (method && method.toUpperCase() !== "POST") || (execution && execution !== "scheduled"))) {
      fail("USAGE", "Use --accept mcp with --tool <name> and a fixed HTTPS endpoint. Only scheduled POST actions are allowed.");
    }
    if (!mcp && tool !== undefined) fail("USAGE", "Use --tool only with --accept mcp.");
    value = {
      kind: "http", origin: target.origin, auth: auth ?? "bearer", accept: accept === "json" ? undefined : accept,
      actions: [{
        name, title: options.label ?? name, method: method?.toUpperCase() ?? (mcp ? "POST" : "GET"),
        path: target.pathname, fields: fields?.split(",").map(field => field.trim()) ?? (mcp ? mcpFields : []),
        dynamic, execution: execution ?? (mcp ? "scheduled" : undefined), ...(mcp && { mcpTool: tool }),
      }],
    };
  }
  const parsed = IntegrationSchema.safeParse(value);
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path.join(".");
    fail("INVALID_CONNECTION", "Check the connection " + (path || "definition") + ". Run milk connections create --help.");
  }
  if (!parsed.data.actions.length) fail("INVALID_CONNECTION", "Include at least one API action.");
  return parsed.data;
}

export async function createConnection(name: string | undefined, options: Options) {
  const { app, org } = options;
  if ((app !== undefined) === !!org || (app !== undefined && !SlugSchema.safeParse(app).success)) {
    fail("USAGE", "Select one scope with --app <slug> or --org.");
  }
  const grants = options.grant?.flatMap(group => group.split(",")) ?? [];
  if (grants.length && (!org || grants.length > 1000 || new Set(grants).size !== grants.length ||
      !grants.every(slug => SlugSchema.safeParse(slug).success))) {
    fail("USAGE", "Use --grant with --org and one or more distinct app slugs.");
  }
  const definition = configure(name, options);
  const label = options.label ?? definition.actions[0].title;
  if (!NewIntegrationSchema.shape.label.safeParse(label).success) {
    fail("INVALID_CONNECTION", "Choose a public label of 1 to 88 characters.");
  }
  const settings = { app, label, definition };
  if (hasArchiveCredential("connection.json", JSON.stringify(settings))) {
    fail("API_SENSITIVE_SETTING", "Keep credentials out of the label, endpoint and definition.");
  }
  // Use the active device or explicit MILK_ORIGIN, never a project-defined
  // destination for credentials. Resolve grants before reading the key.
  const origin = defaultOrigin();
  const [{ organization }, project] = await Promise.all([
    request(origin, "context", {}), app ? request(origin, "detail", {}, app) : undefined,
  ]);
  if (app ? project?.role !== "owner" : !organization.isAdmin) {
    fail("FORBIDDEN", app ? "Use a token from this app's owner." : "Use a token from an organization administrator.");
  }
  const projects: Output<"connectionTarget">[] = [];
  for (let i = 0; i < grants.length; i += 8) {
    const batch = grants.slice(i, i + 8);
    projects.push(...await Promise.all(batch.map(slug => request(origin, "connectionTarget", {}, slug))));
  }
  const destination = definition.kind === "http" ? definition.origin : definition.kind === "mcp" ? definition.connector : "Slack";
  const key = await readCredential(!!options.keyStdin, destination + " via " + origin + " (" + organization.name + (app ? "/" + app : "") + ")");
  if (!ApiKeySchema.safeParse(key).success) fail("API_KEY", "Supply one provider key of 8 to 4096 printable ASCII characters without spaces.");
  if (JSON.stringify(settings).includes(JSON.stringify(key).slice(1, -1))) {
    fail("API_SENSITIVE_SETTING", "Supply the provider key only at the prompt or on standard input.");
  }
  const input = NewIntegrationSchema.safeParse({ ...settings, key, ...(projects.length && { projects }) });
  if (!input.success) fail("INVALID_CONNECTION", "Check the connection label and selected projects.");
  if (Buffer.byteLength(JSON.stringify(input.data)) > 65536) {
    fail("LIMIT", "This connection exceeds 64 KiB. Select fewer projects and grant others in the portal.");
  }
  await request(origin, "newIntegration", input.data);
  const actions = definition.actions.map(action => action.name);
  return {
    ok: true, origin, scope: app ? "app" : "organization", projects: app ? [app] : grants, actions,
    next: !app && !grants.length ? "Grant a project access in " + origin + "/connections#api."
      : "Declare the action names under services.api in milk.yaml and run milk check --connected --json.",
  };
}
