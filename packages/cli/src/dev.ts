import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { create, extract } from "tar";
import { fail } from "./errors.js";
import { directory, inspect, localRoot, read, save } from "./files.js";
import { snapshot, types } from "./project.js";

const archive = fileURLToPath(new URL("./dev.tgz", import.meta.url));
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const random = () => randomBytes(32).toString("hex");

function project() {
  const root = realpathSync(".");
  const home = localRoot(join(homedir(), ".milk-dev"));
  if (home === root || home.startsWith(root + sep) || root.startsWith(home + sep) || root === sep) {
    fail("UNSAFE_PATH", "Keep Milk state outside the project.");
  }
  const name = "milkdev-" + hash(join(home, hash(root))).slice(0, 24);
  return { name, state: join(home, name) };
}

function privatePath(path: string) {
  const stat = inspect(path);
  if (!stat || stat.uid !== process.getuid?.() || (stat.mode & 0o077) ||
      !(stat.isDirectory() || (stat.isFile() && stat.nlink === 1))) {
    fail("UNSAFE_PATH", "Check ownership and private permissions on " + path);
  }
}

async function context(state: string) {
  if (!inspect(archive)) fail("DEV_UNAVAILABLE", "Install the full Milk CLI download.");
  const cli = dirname(archive);
  const target = join(state, hash(Buffer.concat([read(archive), read(join(cli, "cli.mjs"))])));
  if (!inspect(target)) {
    const stage = mkdtempSync(join(state, "build-"));
    try {
      await extract({ file: archive, cwd: stage, strict: true });
      // The postgres OS user reads this public initialization script.
      chmodSync(join(stage, "init-db.sql"), 0o644);
      // Offer the same public download from the local guide. Mount it
      // separately so the Docker context never contains a nested CLI.
      const download = join(stage, "download.tgz");
      if (inspect(join(cli, "package.json"))) {
        const files = ["package.json", "cli.mjs", "sdk.js", "dev.tgz"];
        for (const file of files) {
          if (!inspect(join(cli, file))?.isFile()) fail("DEV_UNAVAILABLE", "Incomplete Milk package.");
        }
        await create({ cwd: cli, prefix: "package", file: download, gzip: true, portable: true }, files);
      } else {
        save(download, read(join(cli, "milk-cli.tgz")));
      }
      chmodSync(download, 0o644);
      renameSync(download, target + ".tgz");
      renameSync(stage, target);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  privatePath(target);
  return target;
}

function docker(cwd: string, name: string, file: string) {
  // No project .env, remote context, Compose overrides or deployment env.
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: homedir(), DEV_DOWNLOAD: basename(cwd) + ".tgz",
  };
  const run = (args: string[], input?: string) => spawnSync("docker", args, {
    cwd, env, input, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
  });
  return (port: number, args: string[], input?: string) => {
    if (!env.DOCKER_HOST) {
      if (process.env.DOCKER_CONTEXT) env.DOCKER_CONTEXT = process.env.DOCKER_CONTEXT;
      const host = process.env.DOCKER_HOST ||
        run(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]).stdout?.trim();
      if (!host) fail("DOCKER_REQUIRED", "Start local Docker with Compose v2.");
      if (!host.startsWith("unix:///")) fail("LOCAL_ONLY", "Use a local Unix socket Docker context.");
      delete env.DOCKER_CONTEXT;
      env.DOCKER_HOST = host;
    }
    env.DEV_PORT = String(port);
    return run(["compose", "-p", name, "--env-file", file, "-f", "compose.yaml", ...args], input);
  };
}

function probe(port: number, host: string) {
  return new Promise<number>(resolve => {
    const server = createServer();
    server.once("error", error => resolve(host === "::1" &&
      ["EAFNOSUPPORT", "EADDRNOTAVAIL"].includes((error as NodeJS.ErrnoException).code ?? "") ? port : 0));
    server.listen(port, host, () => {
      const address = server.address();
      server.close(() => resolve(address && typeof address !== "string" ? address.port : 0));
    });
  });
}

export async function choosePort(requested?: number, previous?: number, running = false) {
  const preferred = requested ?? previous;
  if (preferred && (running && preferred === previous || await probe(preferred, "127.0.0.1")) &&
      await probe(preferred, "::1")) return preferred;
  if (requested) fail("PORT_IN_USE", "Port unavailable on localhost: " + requested);
  for (let count = 0; count < 10; count++) {
    const port = await probe(0, "127.0.0.1");
    if (port && await probe(port, "::1")) return port;
  }
  fail("PORT_UNAVAILABLE", "No free localhost port.");
}

async function setup(stop: boolean) {
  const { name, state } = project();
  if (!directory(state, !stop)) fail("NO_PROJECT", "No local Milk project in this directory.");
  privatePath(dirname(state));
  privatePath(state);
  const env = join(state, "compose.env");
  const passwordFile = join(state, "password.txt");
  if (!stop && !inspect(env) && !inspect(passwordFile)) {
    const password = random();
    save(env, `DEV_ROOT=${random()}\nDEV_DATABASE=${random()}\nDEV_BOOTSTRAP=${random()}\nDEV_SECRET=${random()}\nDEV_PASSWORD=${password}\n`);
    save(passwordFile, password + "\n");
  }
  privatePath(env);
  privatePath(passwordFile);
  const portFile = join(state, "port");
  const previous = inspect(portFile) ? Number(read(portFile)) : undefined;
  if (previous !== undefined && (!Number.isInteger(previous) || previous < 1 || previous > 65535)) {
    fail("INVALID_PORT", "Invalid local port state.");
  }
  const compose = docker(await context(state), name, env);
  return { name, compose, previous, passwordFile, portFile };
}

export async function dev({ port: requested }: { port?: number }) {
  types();
  const { payload, skippedBinaryAssets } = snapshot();
  const { name, compose, previous, passwordFile, portFile } = await setup(false);
  const running = !!previous && (!requested || previous === requested) && compose(previous, ["port", "milk", String(previous)])
    .stdout?.trim() === "127.0.0.1:" + previous;
  let port = await choosePort(requested, previous, running);
  // Another project may claim the probed port during a cold build.
  for (let attempt = 0; ; attempt++) {
    const up = compose(port, ["up", "--build", "--wait", "--wait-timeout", "150"]);
    if (up.status === 0) break;
    if (!/port is already allocated|address already in use/i.test(up.stderr ?? "")) {
      fail("COMPOSE_FAILED", "Check local Docker, Compose v2, image pulls and build connectivity.");
    }
    if (requested || attempt >= 2) fail("PORT_IN_USE", "Port unavailable on localhost: " + port);
    port = await choosePort();
  }
  save(portFile, String(port), true);
  const sync = compose(port, ["exec", "-T", "milk", "node", "dist/sync.mjs"], JSON.stringify(payload));
  if (sync.status !== 0) {
    const code = sync.stderr?.match(/\b(INCOMPATIBLE_SCHEMA|INVALID_DATA|INVALID_ARCHIVE)\b/)?.[1];
    fail(code ?? "SYNC_FAILED", "Check local login, built files, additive schema and seed.");
  }
  const origin = "http://localhost:" + port;
  const slug = payload.manifest.app;
  return {
    project: name, mode: "Démo locale · Connexions simulées",
    url: origin + "/apps/" + slug, studio: origin + "/studio/" + slug,
    instructions: "Ouvrez l’application. Pour vous connecter, utilisez l’adresse ci-dessous et le mot de passe du fichier privé.",
    login: origin + "/login", email: "dev@example.test", passwordFile,
    skippedBinaryAssets,
  };
}

export async function stop() {
  const { name, compose, previous } = await setup(true);
  if (compose(previous ?? 3000, ["stop", "milk", "postgres"]).status !== 0) {
    fail("STOP_FAILED", "Check local Docker and Compose v2.");
  }
  return { stopped: name };
}
