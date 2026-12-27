import { readFileSync } from "node:fs";
import { DeployInputSchema, routes } from "../../core/src/index.js";

// Runs inside the local service via compose exec -T. No credentials or
// project files go through a host port, redirect, shell or argument list.
async function sync() {
  const payload = DeployInputSchema.parse(JSON.parse(readFileSync(0, "utf8")));
  const port = Number(process.env.DEV_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error();
  const origin = new URL("http://localhost:" + port).origin;
  let cookie = "";
  async function api(path: string, input?: unknown) {
    const response = await fetch(origin + "/api/" + path, {
      method: input ? "POST" : "GET", redirect: "error",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify(input), signal: AbortSignal.timeout(60000),
    });
    if (response.headers.has("set-cookie")) {
      cookie = response.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
    }
    return response;
  }
  const account = { email: "dev@example.test", password: process.env.DEV_PASSWORD };
  let login = await api("login", account);
  if (login.status === 401) {
    login = await api("join", { ...account, name: "Démo locale", token: process.env.MILK_BOOTSTRAP_TOKEN });
  }
  if (!login.ok || !cookie) throw Error();
  try {
    const detail = await api("apps/" + payload.manifest.app);
    if (!detail.ok && detail.status !== 404) throw Error();
    const version = detail.ok ? routes.detail.output.parse(await detail.json()).version : undefined;
    const result = await api("deploy", version ? { ...payload, version, preview: true } : payload);
    if (!result.ok) {
      const code = (await result.json()).error?.code;
      if (["INCOMPATIBLE_SCHEMA", "INVALID_DATA", "INVALID_ARCHIVE"].includes(code)) console.error(code);
      throw Error();
    }
    const { revisionId } = routes.deploy.output.parse(await result.json());
    if (version && !(await api("revisions/" + encodeURIComponent(revisionId) + "/promote", { version })).ok) {
      throw Error();
    }
  } finally {
    await api("logout", {});
  }
}

sync().catch(() => { process.exitCode = 1; });
