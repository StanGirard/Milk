#!/usr/bin/env node
import { Command, CommanderError } from "commander";
import { ZodError } from "zod";
import { login } from "./api.js";
import { dev, stop } from "./dev.js";
import { CliError, fail } from "./errors.js";
import { init } from "./init.js";
import { types } from "./project.js";
import { destroy, transfer } from "./lifecycle.js";
import { access, activate, checkout, create, deploy, link, listApps, whoami } from "./workflow.js";

const json = process.argv.slice(2).includes("--json");
const cli = new Command().name("milk").version("1.1.0").description("Author and publish private Milk apps")
  .option("--json", "print a single JSON result").exitOverride()
  .configureOutput({ writeErr: () => {} });

async function run(result: unknown) {
  console.log(JSON.stringify(await result, null, json ? undefined : 2));
}

cli.command("init [slug]").description("Create ./<slug> or initialize the current project without a slug")
  .option("--here", "use the current directory even with an explicit slug")
  .option("--frontend <directory>", "static output directory, e.g. dist")
  .option("--design", "create DESIGN.md")
  .option("--registry [origin]", "add @milk to components.json")
  .action((slug, options) => run(init(slug, options)));
cli.command("login <origin>").description("Verify and store a dedicated CLI token")
  .option("--token-stdin", "read token from a pipe")
  .action((origin, options) => run(login(origin, !!options.tokenStdin)));
cli.command("link <origin>").description("Pin the server for a new project")
  .action(origin => run(link(origin)));
cli.command("whoami").description("Show the signed-in user and the organization pinned to this token")
  .action(() => run(whoami()));
cli.command("apps").description("List apps available to this token in the current organization")
  .action(() => run(listApps()));
cli.command("create <template> <slug>").description("Publish a new private copy of pistes, signal or point-du-matin")
  .action((template, slug) => run(create(template, slug)));
cli.command("access [mode]").description("Show or change organization access (private or organization). Individual grants stay active")
  .action(mode => run(access(mode)));
cli.command("transfer <slug> <email>").description("Hand an app over to another active member. You become an editor")
  .option("--yes", "confirm the transfer")
  .action((slug, email, options) => run(transfer(slug, email, !!options.yes)));
cli.command("delete <slug>").description("Permanently delete an app, its history and all its data")
  .option("--yes", "confirm the permanent deletion")
  .action((slug, options) => run(destroy(slug, !!options.yes)));
cli.command("types").description("Generate milk/client.ts from the current schema")
  .action(() => run(types()));
cli.command("deploy").description("Create a private app or propose a revision")
  .option("--preview", "submit a preview against the pinned version")
  .option("--dry-run", "validate and list files offline")
  .option("--artifact", "save a new .milk/artifact.json during dry run")
  .option("--source <path...>", "choose editable source files and directories")
  .action(options => run(deploy(options)));
cli.command("checkout <url>").description("Retrieve editable live source")
  .option("--into <directory>", "use a new directory instead of ./<slug>")
  .action((url, options) => run(checkout(url, options.into)));
for (const op of ["promote", "rollback"] as const) {
  cli.command(op + " <revision>").description("Activate a revision as owner using the pinned version")
    .action(id => run(activate(op, id)));
}
cli.command("stop").description("Stop local Milk, retaining project data").action(() => run(stop()));
cli.command("dev").description("Start the local runtime")
  .option("--port <port>", "local port")
  .action(options => {
    const port = options.port === undefined ? undefined : Number(options.port);
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      fail("INVALID_PORT", "Expected port 1–65535.");
    }
    if (port === 80) fail("INVALID_PORT", "Use a non-default HTTP port for a canonical localhost URL.");
    return run(dev({ port }));
  });

try {
  await cli.parseAsync();
} catch (error) {
  if (!(error instanceof CommanderError && error.exitCode === 0)) {
    process.exitCode = 1;
    const problem = error instanceof CliError ? error :
      error instanceof CommanderError ? new CliError("USAGE", "Invalid arguments. Run milk --help.") :
      error instanceof ZodError ? new CliError("INVALID_DATA", "Check project data and local configuration.") :
      new CliError("IO_ERROR", "Check paths, permissions and available disk space.");
    const { code, message } = problem;
    if (json) console.log(JSON.stringify({ error: { code, message } }));
    else console.error(code + ": " + message);
  }
}
