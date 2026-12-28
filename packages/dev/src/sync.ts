import { z } from "zod";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { homedir } from "node:os";
import { archiveHash } from "../../../apps/server/src/publisher/archive.js";
import { DeployInputSchema, routes } from "../../core/src/index.js";
import { incompatible } from "../../cli/src/explain.js";

// The CLI reads one JSON line from stderr. Never include request contents.
class SyncError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

// Runs inside the local service via compose exec -T. No credentials or
// project files go through a host port, redirect, shell or argument list.
async function sync() {
  const payload = DeployInputSchema.parse(JSON.parse(readFileSync(0, "utf8")));
  const port = Number(process.env.DEV_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error();
  const origin = new URL("http://localhost:" + port).origin;
  let cookie = "";
  async function api(path: string, input?: unknown, method = input ? "POST" : "GET") {
    const response = await fetch(origin + "/api/" + path, {
      method, redirect: "error",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify(input), signal: AbortSignal.timeout(60000),
    });
    if (response.headers.has("set-cookie")) {
      cookie = response.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
    }
    return response;
  }
  // Reuse a regular, revocable session within this container. Rapid
  // edits must not consume the server's login attempt budget.
  const session = join(homedir(), ".milk-dev-session");
  const email = "dev@example.test";
  if (existsSync(session)) cookie = readFileSync(session, "utf8");
  if (!cookie || routes.me.output.parse(await (await api("me")).json()).user?.email !== email) {
    cookie = "";
    const account = { email, password: process.env.DEV_PASSWORD };
    let login = await api("login", account);
    if (login.status === 401) {
      login = await api("join", { ...account, name: "Démo locale", token: process.env.MILK_BOOTSTRAP_TOKEN });
    }
    if (!login.ok || !cookie) {
      throw new SyncError("LOCAL_LOGIN", login.status === 429
        ? "Too many local sign-in attempts. Wait a few minutes, then rerun milk dev."
        : "The local database was created with another password. Run milk dev --reset to start again with an empty local database.");
    }
    const temp = session + randomUUID();
    writeFileSync(temp, cookie, { mode: 0o600, flag: "wx" });
    renameSync(temp, session);
  }
  const slug = payload.manifest.app;
  // Match a fresh production installation's private file semantics locally.
  // Never override a deliberate pause, including when re-syncing the app.
  async function localStorage() {
    if (!payload.manifest.services?.storage) return;
    const response = await api("apps/" + slug + "/services");
    if (!response.ok) throw Error();
    const settings = routes.services.output.parse(await response.json());
    if (!settings.storage.configured) {
      const connected = await api("apps/" + slug + "/storage", { provider: "milk" }, "PUT");
      if (!connected.ok) throw new SyncError("LOCAL_STORAGE", "Activate Milk storage in the local Studio.");
    }
  }
  const detail = await api("apps/" + slug);
  if (!detail.ok && detail.status !== 404) throw Error();
  const current = detail.ok ? routes.detail.output.parse(await detail.json()) : undefined;
  const version = current?.version;
  if (current) {
    const audit = await api("apps/" + slug + "/audit");
    if (!audit.ok) throw Error();
    const { events } = routes.audit.output.parse(await audit.json());
    const live = events.find(event => event.details.revisionId === current.revisionId &&
      event.details.version === version && ["deploy", "promote", "rollback"].includes(event.action));
    if (live?.details.sha256 === archiveHash(payload)) return localStorage();
  }
  const result = await api("deploy", version ? { ...payload, version, preview: true } : payload);
  if (!result.ok) {
    const code = String((await result.json()).error?.code);
    if (code === "INCOMPATIBLE_SCHEMA") {
      const live = await api("apps/" + slug + "/checkout");
      const detail = live.ok ? incompatible(routes.checkout.output.parse(await live.json()), payload) : "";
      throw new SyncError(code, detail + " For a schema that was never published, milk dev --reset starts again with an empty local database.");
    }
    if (code === "INVALID_DATA") throw new SyncError(code, "The local database refused the tables or seed. Check their names and types.");
    if (code === "INVALID_ARCHIVE") throw new SyncError(code, "The local server refused a file name or its contents. Check milk deploy --dry-run --json.");
    throw new SyncError("SYNC_FAILED", "The local server refused the app (HTTP " + result.status + ").");
  }
  // As in the CLI, z.httpUrl excludes localhost. Require the exact
  // local origin and expected route for both responses.
  const url = origin + "/apps/" + slug;
  const schema = routes.deploy.output.extend({ slug: z.literal(slug), url: z.string() });
  const release = schema.parse(await result.json());
  const id = encodeURIComponent(release.revisionId);
  if (release.version !== (version ?? 1) || release.preview !== !!version ||
      release.url !== url + (version ? "/preview/" + id : "")) throw Error();
  if (version) {
    const response = await api("revisions/" + id + "/promote", { version });
    if (!response.ok) throw Error();
    const live = schema.parse(await response.json());
    if (live.preview || live.version !== version + 1 || live.url !== url ||
        live.revisionId !== release.revisionId) throw Error();
  }
  await localStorage();
}

sync().catch(error => {
  process.exitCode = 1;
  if (error instanceof SyncError) console.error(JSON.stringify({ code: error.code, message: error.message.trim() }));
});
