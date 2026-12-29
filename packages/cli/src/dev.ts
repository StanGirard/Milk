import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { create, extract } from "tar";
import { z } from "zod";
import type { ActionSignature } from "../../core/src/index.js";
import { blockers } from "../../core/src/analyze.js";
import { fail } from "./errors.js";
import { directory, inspect, localRoot, optional, read, save } from "./files.js";
import { manifestFrom, snapshot, types } from "./project.js";

const archive = fileURLToPath(new URL("./dev.tgz", import.meta.url));
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const random = () => randomBytes(32).toString("hex");

function project() {
  const root = realpathSync(".");
  const home = localRoot(join(homedir(), ".milk-dev"));
  if (home === root || home.startsWith(root + sep) || root.startsWith(home + sep) || root === sep) {
    fail("UNSAFE_PATH", "Move the project out of " + home + " and away from the root of the disk. Local Milk state must stay outside it.");
  }
  const name = "milkdev-" + hash(join(home, hash(root))).slice(0, 24);
  return { name, state: join(home, name) };
}

function privatePath(path: string) {
  const stat = inspect(path);
  if (!stat || stat.uid !== process.getuid?.() || (stat.mode & 0o077) ||
      !(stat.isDirectory() || (stat.isFile() && stat.nlink === 1))) {
    fail("UNSAFE_PATH", path + " must belong to you and be private. Check its owner, then run chmod go-rwx on it.");
  }
}

async function context(state: string) {
  if (!inspect(archive)) fail("DEV_UNAVAILABLE", "This CLI lacks the local server. Reinstall milk-cli.tgz from your Milk server.");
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

const withoutDocker = "Without Docker you can still edit, run milk types and check with milk deploy --dry-run.";
// Recognize the common causes in Docker's own words. The complete output
// stays in a private log, since a build can print anything.
function dockerProblem(output: string, log: string): never {
  const problems: [RegExp, string, string][] = [
    [/'compose' is not a docker command|unknown (?:shorthand )?flag|unknown command: docker compose|--wait-timeout/i, "COMPOSE_REQUIRED",
      "This Docker has no recent Compose. Install the Compose plugin v2.24+ and check docker compose version."],
    [/permission denied while trying to connect|docker\.sock[^\n]*permission denied/i, "DOCKER_PERMISSION",
      "Your account cannot use Docker. Add it to the docker group and open a new session, or use Docker Desktop or rootless Docker."],
    [/cannot connect to the docker daemon|failed to connect to the docker API|docker daemon running|docker\.sock/i, "DOCKER_NOT_RUNNING",
      "Docker is installed but not running. Start Docker Desktop, or sudo systemctl start docker, then rerun milk dev. " + withoutDocker],
    [/no space left on device/i, "DOCKER_DISK_FULL", "Docker has no disk space left. Check docker system df and free some space."],
    [/failed to resolve|dial tcp|i\/o timeout|TLS handshake|toomanyrequests|no such host|pull access denied|network is unreachable|npm error (?:code|network)/i, "DOCKER_DOWNLOAD_FAILED",
      "Docker could not download an image or a package. Check the network, proxy and registry access, then rerun milk dev."],
  ];
  const [, code, message] = problems.find(([pattern]) => pattern.test(output)) ??
    [, "COMPOSE_FAILED", "The local services did not start."];
  fail(code, message + " Details: " + log);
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
      let host = process.env.DOCKER_HOST;
      if (!host) {
        const context = run(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]);
        if ((context.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
          fail("DOCKER_REQUIRED", "The docker command was not found. Install Docker Desktop, or Docker Engine 28+ with Compose v2.24+. " + withoutDocker);
        }
        host = context.stdout?.trim();
      }
      if (!host) fail("DOCKER_REQUIRED", "Docker has no usable context. Check docker context ls and docker info. " + withoutDocker);
      if (!host.startsWith("unix:///")) {
        fail("LOCAL_ONLY", "Docker points to another machine or a TCP address. Milk only uses a local Unix socket: unset DOCKER_HOST, or choose a local context with docker context use default.");
      }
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

const portHelp = (port: number) => "Port " + port + " is already used on localhost. Omit --port to let Milk choose a free one, or name another.";
export async function choosePort(requested?: number, previous?: number, running = false) {
  const preferred = requested ?? previous;
  if (preferred && (running && preferred === previous || await probe(preferred, "127.0.0.1")) &&
      await probe(preferred, "::1")) return preferred;
  if (requested) fail("PORT_IN_USE", portHelp(requested));
  for (let count = 0; count < 10; count++) {
    const port = await probe(0, "127.0.0.1");
    if (port && await probe(port, "::1")) return port;
  }
  fail("PORT_UNAVAILABLE", "No free localhost port found. Name one with milk dev --port 4100.");
}

async function setup(stop: boolean) {
  // Private modes and ownership guard the local password. Windows has neither.
  if (process.platform === "win32") {
    fail("WSL_REQUIRED", "On Windows, run milk dev inside WSL 2 with Docker Desktop's WSL integration. The other commands also work in PowerShell.");
  }
  const { name, state } = project();
  if (!directory(state, !stop)) fail("NO_PROJECT", "Nothing to stop: milk dev was never started from this directory. If it runs for another project, run milk stop in that project's root.");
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
  return { name, state, compose, previous, passwordFile, portFile };
}

const report = z.object({ code: z.string().regex(/^[A-Z_]{1,64}$/), message: z.string().max(4000) });

// The server reports one JSON line among whatever else reaches stderr.
export function syncProblem(stderr: string) {
  for (const line of stderr.split("\n").reverse()) {
    if (!line.startsWith("{")) continue;
    try {
      return report.parse(JSON.parse(line));
    } catch {
      // Not the report.
    }
  }
}

type DevOptions = { contracts?: ActionSignature[]; port?: number; reset?: boolean; notify?: (message: string) => void };
export async function dev({ port: requested, reset, notify, contracts }: DevOptions) {
  const manifest = manifestFrom();
  const typed = manifest.services || manifest.connections || optional("milk/client.ts");
  if (typed) types(contracts, true);
  const { payload, skippedBinaryAssets, excluded, warnings, diagnostics } = snapshot();
  const errors = blockers(diagnostics);
  if (errors) fail("CHECKS_FAILED", errors + "\nRun milk check --json to see every finding.");
  const { name, state, compose, previous, passwordFile, portFile } = await setup(false);
  // Only this directory's Compose project. Published data lives elsewhere.
  if (reset && compose(previous ?? 3000, ["down", "--volumes"]).status !== 0) {
    fail("RESET_FAILED", "The local database could not be removed. Check that Docker is running.");
  }
  if (!previous) notify?.("Starting the local server. The first start downloads images and can take several minutes.");
  const running = !!previous && (!requested || previous === requested) && compose(previous, ["port", "milk", String(previous)])
    .stdout?.trim() === "127.0.0.1:" + previous;
  let port = await choosePort(requested, previous, running);
  // Another project may claim the probed port during a cold build.
  for (let attempt = 0; ; attempt++) {
    const up = compose(port, ["up", "--build", "--wait", "--wait-timeout", "150"]);
    if (up.status === 0) break;
    if (!/port is already allocated|address already in use/i.test(up.stderr ?? "")) {
      const log = join(state, "compose.log");
      save(log, (up.stdout ?? "") + (up.stderr ?? ""), true);
      dockerProblem(up.stderr ?? "", log);
    }
    if (requested || attempt >= 2) fail("PORT_IN_USE", portHelp(port));
    port = await choosePort();
  }
  save(portFile, String(port), true);
  const sync = compose(port, ["exec", "-T", "milk", "node", "dist/sync.mjs"], JSON.stringify(payload));
  if (sync.status !== 0) {
    const problem = syncProblem(sync.stderr ?? "");
    if (problem) fail(problem.code, problem.message);
    fail("SYNC_FAILED", "The local server did not accept the app. Rerun milk dev. If it fails again, milk dev --reset starts with an empty local database.");
  }
  const origin = "http://localhost:" + port;
  const slug = payload.manifest.app;
  return {
    project: name, mode: "Démo locale · Connexions simulées",
    url: origin + "/apps/" + slug, studio: origin + "/studio/" + slug,
    instructions: "Ouvrez l’application. Pour vous connecter, utilisez l’adresse ci-dessous et le mot de passe du fichier privé.",
    login: origin + "/login", email: "dev@example.test", passwordFile,
    skippedBinaryAssets, excluded, warnings, diagnostics,
  };
}

export async function stop() {
  const { name, compose, previous } = await setup(true);
  if (compose(previous ?? 3000, ["stop", "milk", "postgres"]).status !== 0) {
    fail("STOP_FAILED", "Docker could not stop " + name + ". Check docker info.");
  }
  return { stopped: name };
}
