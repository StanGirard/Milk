#!/usr/bin/env node
import { Command, CommanderError } from "commander";
import { ZodError } from "zod";
import { manageJobs } from "./jobs.js";
import { login } from "./api.js";
import { dev, stop } from "./dev.js";
import { CliError, fail } from "./errors.js";
import { describe } from "./explain.js";
import { guide } from "./guide.js";
import { init } from "./init.js";
import { types } from "./project.js";
import { destroy, transfer } from "./lifecycle.js";
import { access, actionTypes, activate, check, checkout, create, deploy, exchanges, integrations, jobs, link, listApps, status, templates, whoami } from "./workflow.js";

const json = process.argv.slice(2).includes("--json");
const cli = new Command().name("milk").version("1.7.1").description("Author and publish private Milk apps")
  .option("--json", "print one JSON object, also for errors").exitOverride()
  .configureOutput({ writeErr: () => {} }).configureHelp({ showGlobalOptions: true })
  .addHelpText("after", `
New app      milk init mon-app, cd mon-app, edit web/, milk dev
Check        milk check --json, or milk check --strict --json in CI
Schedule     milk jobs [slug-or-preview-url] --json, review cron, JavaScript and task tests
Publish      milk deploy --dry-run --json, then milk deploy --json (needs milk login)
Draft        milk deploy --draft --json, test the URL, then milk promote <revisionId>
Update       milk checkout <url>, edit, milk deploy --preview --json or milk deploy --publish --json
Rules        milk guide explains the data model, the browser SDK and what an app cannot do

Exit code 0 means success, 1 any failure. With --json a failure prints {"error":{"code","message"}}.`);

async function run(result: unknown) {
  console.log(JSON.stringify(await result, null, json ? undefined : 2));
}

cli.command("guide").description("Print the rules for building an app: data, SDK, sandbox limits, checklist")
  .action(() => json ? run({ guide }) : console.log(guide));
cli.command("init [slug]").description("Create ./<slug>, or prepare the current project when no slug is given")
  .option("--here", "use the current directory even with an explicit slug")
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
cli.command("apps").description("List apps available to this token in the current organization")
  .action(() => run(listApps()));
cli.command("create <template> <slug>").description("Start a private release or a draft from " + templates.join(", "))
  .option("--draft", "make a private draft without activating a live version")
  .option("--balance-action <name>", "Stripe balance action for tresorerie (draft only)")
  .option("--slack-action <name>", "optional reviewed Slack delivery for tresorerie")
  .action((template, slug, options) => run(create(template, slug, !!options.draft, {
    balanceAction: options.balanceAction, slackAction: options.slackAction,
  })));
cli.command("jobs [app]").description("List scheduled jobs, advisory tests and live runs for the current project, slug, app or preview URL")
  .option("--enable <names...>", "enable the named schedules on the live version as its owner")
  .option("--disable <names...>", "pause the named schedules on the live version as its owner")
  .option("--test <name>", "test a job with its real source without storing a report or changing its schedule")
  .option("--confirm-post", "confirm that the selected POST operations can have external effects")
  .option("--if-version <integer>", "refuse to change or test a different live version")
  .action((app, options) => run(Object.keys(options).length ? manageJobs(app, options) : jobs(app)));
cli.command("status").description("Compare this directory with the live app, list revision IDs and errors met in browsers")
  .action(() => run(status()));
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
  .option("--connected", "check API calls and schedules against this app’s Milk configuration without running them")
  .option("--source <path...>", "replace the default choice of editable source files")
  .action(async options => {
    const report = check(options, options.connected ? await actionTypes() : undefined);
    if ("error" in report) process.exitCode = 1;
    return run(report);
  });
cli.command("deploy").description("Publish a new private app, save a draft or explicitly release a new version")
  .option("--draft", "save an isolated draft, even before the first publication")
  .option("--publish", "publish the local version now (owner only)")
  .option("--preview", "propose an update of the published app without changing it")
  .option("--dry-run", "check the project offline: files, exclusions and warnings")
  .option("--artifact", "with --dry-run, save the payload to .milk/artifact.json")
  .option("--source <path...>", "replace the default choice of editable source files")
  .action(options => run(deploy(options)));
cli.command("checkout <url>").description("Copy the source from a live URL, a current preview URL or an app slug to a new directory")
  .option("--into <directory>", "use a new directory instead of ./<slug>")
  .action((url, options) => run(checkout(url, options.into)));
for (const op of ["promote", "rollback"] as const) {
  cli.command(op + " <revision>").description(op === "promote"
    ? "Put a proposed preview live, as the owner" : "Put an earlier live revision back, as the owner. Data stays")
    .action(id => run(activate(op, id)));
}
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
  const [name] = process.argv.slice(2).filter(argument => !argument.startsWith("-"));
  const known = cli.commands.some(command => command.name() === name);
  const detail = error.message.replace(/^error: /, "").replace(/=[^']*'/g, "'").split("\n").join(" ");
  const problem = error.code === "commander.unknownCommand" && /[^a-z-]|.{24}/.test(name ?? "") ? "unknown command" : detail;
  return new CliError("USAGE", problem[0].toUpperCase() + problem.slice(1) + (/[.?!)]$/.test(problem) ? "" : ".") +
    " Run milk " + (known ? name + " " : "") + "--help.");
}

function explain(error: unknown) {
  if (error instanceof CliError) return error;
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
    else console.error(code + ": " + message);
  }
}
