import { realpathSync } from "node:fs";
import { relative, resolve } from "node:path";
import type { Plugin } from "vite";
import { database, finishBuild, manifestFrom, snapshot, startBuild, types } from "../../cli/src/project.js";
import { addBlocks } from "../../cli/src/blocks.js";
import { analyze, blockers } from "../../core/src/analyze.js";
import { addHead } from "../../kit/src/install.js";
import { checkTypes } from "./check.js";

export type MilkOptions = { blocks?: string[]; registryRevision?: string; strict?: boolean };

// Static builds only. The real SDK handshake, identity and service simulators
// belong to a Milk player (milk dev or an isolated draft).
export default function milk(options: MilkOptions = {}): Plugin {
  let manifest: ReturnType<typeof manifestFrom>;
  let schema: ReturnType<typeof database>;
  let out: string;
  let record: ReturnType<typeof finishBuild>;
  const root = process.cwd();
  return {
    name: "milk",
    enforce: "post",
    apply: "build",
    config() { return { base: "./", build: { modulePreload: { polyfill: false } } }; },
    configResolved(config) {
      if (realpathSync(config.root) !== realpathSync(root) || config.build.ssr || config.build.lib || !config.build.write) {
        throw new Error("Run vite build from the Milk project root and write a static app with index.html.");
      }
      out = resolve(config.root, config.build.outDir);
    },
    buildStart() {
      startBuild();
      manifest = manifestFrom();
      if (resolve(root, manifest.frontend) !== out) this.error("Vite outDir must match frontend in milk.yaml.");
      const model = manifest.services?.database;
      for (const file of ["milk.yaml", model?.schema, model?.seed]) if (file) this.addWatchFile(resolve(root, file));
      schema = database(manifest);
      if (options.blocks?.length) {
        const plan = addBlocks(options.blocks, { compiled: true, revision: options.registryRevision });
        if (plan.added.length) this.info("Milk added " + plan.added.join(", ") + ". Use the JS and CSS imports in your source.");
      }
      types(undefined, true);
      record = finishBuild(manifest);
      checkTypes(root);
    },
    transform(code, id) {
      const file = relative(root, id).replaceAll("\\", "/");
      if (id.startsWith("\0") || file.startsWith("../") || file.includes("node_modules/") ||
          !/\.[cm]?[jt]sx?$/.test(file) || !/\bmilk\b/.test(code)) return;
      for (const issue of analyze({ assets: {}, manifest }, schema, undefined, { file, code })) {
        const message = file + ":" + issue.line + " [" + issue.code + "] " + issue.message;
        if (issue.severity === "error" || options.strict) this.error(message, { line: issue.line, column: 0 });
        this.warn(message, { line: issue.line, column: 0 });
      }
    },
    transformIndexHtml: {
      order: "post",
      handler(html) { return addHead(html); },
    },
    writeBundle: {
      sequential: true,
      order: "post",
      handler() {
        const { payload, diagnostics, warnings } = snapshot(undefined, undefined, true);
        const errors = blockers(diagnostics);
        if (errors) this.error(errors);
        for (const issue of diagnostics) warnings.push(issue.file + ":" + issue.line + " [" + issue.code + "] " + issue.message);
        if (warnings.length && options.strict) this.error(warnings.join("\n"));
        for (const warning of warnings) this.warn(warning);
        record(payload.assets);
      },
    },
  };
}
