#!/usr/bin/env node
import { Command, CommanderError } from "commander";
import { ZodError } from "zod";
import { addBlocks } from "./blocks.js";
import { createConnection } from "./connections.js";
import { share } from "./share.js";
import { skills } from "./skills.js";
import { BlockError, listBlocks } from "../../kit/src/catalog.js";
import { manageJobs } from "./jobs.js";
import { login } from "./api.js";
import { dev, stop } from "./dev.js";
import { terminal } from "./display.js";
import { CliError, fail } from "./errors.js";
import { describe } from "./explain.js";
import { guide } from "./guide.js";
import { init } from "./init.js";
import { types } from "./project.js";
import { destroy, transfer } from "./lifecycle.js";
import { access, actionTypes, activate, check, checkout, create, deploy, exchanges, integrations, jobs, link, listApps, status, templates, whoami } from "./workflow.js";

const json = process.argv.slice(2).includes("--json");
const cli = new Command().name("milk").version("1.10.1").description("Author and publish private Milk apps")
  .option("--json", "print one JSON object, also for errors").exitOverride()
  .configureOutput({ writeErr: () => {} }).configureHelp({ showGlobalOptions: true })
  .addHelpText("after", `
New app      milk init mon-app, cd mon-app, edit web/, milk dev
Blocks       milk blocks, milk add data-table brief, milk check --strict --json
Check        milk check --json, or milk check --strict --json in CI
Schedule     milk jobs [slug-or-preview-url] --test-all --json, milk jobs <slug> --verify --json
Publish      milk deploy --dry-run --json, then milk deploy --json (needs milk login)
Draft        milk deploy --draft --json, test the URL, then milk promote <revisionId>
Resume       milk status <slug-or-preview-url> --json, then use the suggested checkout command
Update       milk checkout <url>, edit, milk deploy --preview --json or milk deploy --publish --json
Rules        milk guide explains the data model, the browser SDK and what an app cannot do

Exit code 0 means success, 1 any failure. With --json a failure prints {"error":{"code","message"}}.`);

const view = !json && process.stdout.isTTY ? terminal(process.stdout.columns) : undefined;
async function run<T>(result: T | Promise<T>, format?: (report: T) => string) {
  const report = await result;
  console.log(format ? format(report) : JSON.stringify(report, null, json ? undefined : 2));
}

cli.command("guide").description("Print the rules for building an app: data, SDK, sandbox limits, checklist")
  .action(() => json ? run({ guide }) : console.log(guide));
cli.command("skills [name]").description("List or read skills offline, export project skills or package the private MCP plugin")
  .option("--project <client>", "add local skills for codex or claude, keeping existing files")
  .option("--codex <directory>", "create a local marketplace with the Milk MCP server and all five skills")
  .option("--origin <url>", "Milk server for the Codex plugin, defaults to the current connection")
  .action((name, options) => {
    const result = skills(name, options);
    if (!json && "content" in result) return console.log(result.content);
    return run(result);
  });
cli.command("blocks [names...]").description("Explore connected elements and editable Milk blocks, including imports and examples")
  .action(names => run(listBlocks(names), view?.blocks));
cli.command("add <blocks...>").description("Add editable Milk blocks with local styles and dependencies, keeping customized files")
  .option("--dry-run", "show the exact plan without changing files")
  .option("--compiled", "put modules in src/milk-ui for a custom build")
  .option("--revision <id>", "require the registry revision shown by milk blocks")
  .action((names, options) => run(addBlocks(names, options)));
cli.command("init [slug]").description("Create ./<slug>, or prepare the current project when no slug is given")
  .option("--here", "use the current directory even with an explicit slug")
  .option("--vite", "start a new Vite + TypeScript project with a personal table")
  .option("--origin <url>", "Milk server for the optional Vite package")
  .option("--frontend <directory>", "directory holding the built index.html, e.g. dist")
  .option("--design", "create DESIGN.md, a list of visual decisions to fill in")
  .option("--registry [origin]", "add the @milk shadcn registry to components.json")
  .action((slug, options) => run(init(slug, options)));
cli.command("login <origin>").description("Verify and store a CLI token created in the portal under Jetons CLI")
  .option("--token-stdin", "read token from a pipe")
  .action((origin, options) => run(login(origin, !!options.tokenStdin)));
cli.command("link <origin>").description("Choose the server a new project will be published to")
  .action(origin => run(link(origin)));
cli.command("whoami").description("Show the signed-in user and the organization pinned to this token")
  .action(() => run(whoami()));
cli.command("exchanges").description("List operations offered to the current project for services.imports")
  .action(() => run(exchanges()));
cli.command("integrations").description("List your organization's reusable API actions, their methods and accepted fields")
  .action(() => run(integrations()));
cli.command("connections").description("Manage project or organization connections")
  .command("create [name]").description("Create an API connection with a fresh provider key supplied at a hidden prompt or via --key-stdin")
  .option("--app <slug>", "connect one app you own")
  .option("--org", "create an organization connection as an administrator")
  .option("--grant <slugs...>", "give these projects all actions of this new organization connection")
  .option("--label <label>", "public label for the connection")
  .option("--url <url>", "HTTPS provider URL with a fixed path, or origin with --dynamic")
  .option("--method <method>", "GET (default) or POST")
  .option("--auth <scheme>", "bearer (default), authorization, x-api-key, api-key, apikey, x-goog-api-key, x-auth-token or token")
  .option("--fields <names>", "comma-separated query or JSON body field names for a fixed path")
  .option("--dynamic", "let the app choose relative paths on this origin")
  .option("--execution <mode>", "scheduled or both, omit for interactive use only")
  .option("--accept <format>", "json (default), json-sse or mcp for an initialized MCP job session")
  .option("--tool <name>", "one allowed MCP tool for --accept mcp (fixed POST, jobs only)")
  .option("--definition <file>", "strict JSON integration definition with actions and no key, replaces the name and HTTP options")
  .option("--key-stdin", "read one fresh provider key from standard input")
  .action((name, options) => run(createConnection(name, options)));
cli.command("apps").description("List apps available to this token in the current organization")
  .action(() => run(listApps(), view?.apps));
cli.command("create <template> <slug>").description("Start a private release or a draft from " + templates.join(", "))
  .option("--draft", "make a private draft without activating a live version")
  .option("--balance-action <name>", "Stripe balance action for tresorerie (draft only)")
  .option("--slack-action <name>", "optional reviewed Slack delivery for tresorerie")
  .action((template, slug, options) => run(create(template, slug, !!options.draft, {
    balanceAction: options.balanceAction, slackAction: options.slackAction,
  })));
cli.command("jobs [app]").description("Inspect jobs for a project, slug, app domain or preview URL. Use a slug or canonical URL for changes and tests")
  .option("--enable <names...>", "enable the named schedules on the live version as its owner")
  .option("--disable <names...>", "pause the named schedules on the live version as its owner")
  .option("--test-all", "test read-only sources and local jobs once, skip external POSTs, never store rows")
  .option("--test <name>", "test a job with its real source without storing a report or changing its schedule")
  .option("--verify", "check the latest scheduled runs and count target rows on a live app, without running jobs")
  .option("--expect <names...>", "with --verify, require these sources too, including a paused or removed job")
  .option("--track <name>", "include a report source in health checks without changing its schedule (owner)")
  .option("--untrack <name>", "remove a report source from expected coverage without pausing its schedule (owner)")
  .option("--confirm-post", "confirm that the selected POST operations can have external effects")
  .option("--if-version <integer>", "refuse to change, test or verify a different live version")
  .action((app, options) => run(Object.keys(options).length ? manageJobs(app, options) : jobs(app), view?.jobs));
cli.command("status [app]").description("Compare this directory with the live app, or inspect a slug, app domain, preview or review URL from anywhere")
  .action(app => run(status(app), view?.status));
cli.command("share [app]").description("Check a slug, live URL or app domain and get a fresh public preview link without changing access")
  .action(app => run(share(app), view?.share));
cli.command("access [mode]").description("Show public visibility and change organization access (private or organization). Manage public access in Studio")
  .action(mode => run(access(mode)));
cli.command("transfer <slug> <email>").description("Hand an app over to another active member. You become an editor")
  .option("--yes", "confirm the transfer")
  .action((slug, email, options) => run(transfer(slug, email, !!options.yes)));
cli.command("delete <slug>").description("Permanently delete an app, its history and all its data")
  .option("--yes", "confirm the permanent deletion")
  .action((slug, options) => run(destroy(slug, !!options.yes)));
cli.command("types").description("Generate milk/client.ts, the typed SDK module, from tables, shared app operations, API actions and connections")
  .option("--connected", "use public parameter definitions from this app's Milk server")
  .action(async options => run(types(options.connected ? await actionTypes() : undefined)));
cli.command("check").description("Check local files and report blocking errors before publication")
  .option("--strict", "also fail on warnings and skipped binary assets")
  .option("--connected", "compare the live schema, API definitions and schedules without running them")
  .option("--source <path...>", "replace the default choice of editable source files")
  .action(async options => {
    const report = await check(options, options.connected ? await actionTypes() : undefined);
    if ("error" in report) process.exitCode = 1;
    return run(report, view?.checks);
  });
function scheduleOptions(command: Command) {
  return command.option("--jobs <policy>", "auto (default) or paused for new or changed jobs. Existing pauses are kept.")
    .option("--confirm-post", "also schedule new or changed provider POSTs after reviewing their effects");
}
scheduleOptions(cli.command("deploy").description("Publish a new private app, save a draft or explicitly release a new version"))
  .option("--draft", "save an isolated draft, even before the first publication")
  .option("--publish", "publish the local version now (owner only)")
  .option("--preview", "propose an update of the published app without changing it")
  .option("--dry-run", "check the project offline: files, exclusions and warnings")
  .option("--artifact", "with --dry-run, save the payload to .milk/artifact.json")
  .option("--source <path...>", "replace the default choice of editable source files")
  .action(options => run(deploy(options), view?.deploy));
cli.command("checkout <url>").description("Copy the source from a live URL, a current preview URL or an app slug to a new directory")
  .option("--into <directory>", "use a new directory instead of ./<slug>")
  .option("--if-revision <id>", "refuse to write files if the returned revision differs from this ID")
  .action((url, options) => run(checkout(url, options.into, options.ifRevision)));
scheduleOptions(cli.command("promote <revision>").description("Put a proposed preview live, as the owner"))
  .action((id, options) => run(activate("promote", id, options), view?.promote));
cli.command("rollback <revision>").description("Restore a previous live revision. Data stays. Changed schedules remain paused.")
  .action(id => run(activate("rollback", id), view?.rollback));
cli.command("stop").description("Stop the local server of this project and keep its data").action(() => run(stop()));
cli.command("dev").description("Start the local server with Docker, or send it the current files")
  .option("--connected", "use the project's remote action definitions for local type generation")
  .option("--port <port>", "local port instead of a free one")
  .option("--reset", "delete this project's local database first, then apply the schema and seed")
  .action(async options => {
    const port = options.port === undefined ? undefined : Number(options.port);
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      fail("INVALID_PORT", "Expected --port with a number from 1 to 65535.");
    }
    if (port === 80) fail("INVALID_PORT", "Use a non-default HTTP port for a canonical localhost URL.");
    return run(dev({ port, contracts: options.connected ? await actionTypes() : undefined, reset: !!options.reset, notify: json ? undefined : console.error }));
  });

// Repeat what was wrong without a value that could be a pasted token.
function usage(error: CommanderError) {
  if (process.argv.slice(2).includes("connections")) {
    return new CliError("USAGE", "Check milk connections create --help. Use the hidden prompt or --key-stdin for your provider key.");
  }
  const [name] = process.argv.slice(2).filter(argument => !argument.startsWith("-"));
  const known = cli.commands.some(command => command.name() === name);
  const detail = error.message.replace(/^error: /, "").replace(/=[^']*'/g, "'").split("\n").join(" ");
  const problem = error.code === "commander.unknownCommand" && /[^a-z-]|.{24}/.test(name ?? "") ? "unknown command" : detail;
  return new CliError("USAGE", problem[0].toUpperCase() + problem.slice(1) + (/[.?!)]$/.test(problem) ? "" : ".") +
    " Run milk " + (known ? name + " " : "") + "--help.");
}

function explain(error: unknown) {
  if (error instanceof CliError || error instanceof BlockError) return error;
  if (error instanceof CommanderError) return usage(error);
  if (error instanceof ZodError) return new CliError("INVALID_DATA", "Unexpected value in local Milk state, " + describe(error) + ". Check .milk/link.json and MILK_ORIGIN, or run milk login again.");
  const { code, path, message } = error as NodeJS.ErrnoException;
  return new CliError("IO_ERROR", code && path ? code + " on " + path + ". Check that the path exists, its permissions and free disk space."
    : "Unexpected failure: " + message);
}

try {
  if (!process.argv.slice(2).some(argument => argument !== "--json")) cli.outputHelp();
  else await cli.parseAsync();
} catch (error) {
  if (!(error instanceof CommanderError && error.exitCode === 0)) {
    process.exitCode = 1;
    const { code, message } = explain(error);
    if (json) console.log(JSON.stringify({ error: { code, message } }));
    else console.error(process.stderr.isTTY ? terminal(process.stderr.columns).error(code, message) : code + ": " + message);
  }
}
